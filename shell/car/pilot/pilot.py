"""Local single-operator pilot. SI units, map frame, flat floors."""
import argparse
import heapq
import json
import math
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

clock = time.monotonic
lock = threading.RLock()


def wheels(vx, vy, yaw, radius, half_length, half_width):
    turn = yaw * (half_length + half_width)
    return [v / radius for v in (vx-vy-turn, vx+vy+turn, vx+vy-turn, vx-vy+turn)]


class Grid:
    def __init__(self, w, h, res, x, y, data, margin):
        if not (0 < w*h == len(data) <= 1000000 and .02 <= res <= 1
                and 0 < margin <= 1 and math.isfinite(x+y)):
            raise ValueError("地图参数异常")
        self.meta = [w,h,res,x,y]
        self.raw = bytes(0 if v == 0 else 1 for v in data)
        # Square inflation via summed area table, including unknown and edges.
        d = math.ceil(margin/res)
        sums = [0]*((w+1)*(h+1))
        for j in range(h):
            row = 0
            for i in range(w):
                row += self.raw[j*w+i]
                k = j*(w+1)+i+1
                sums[k+w+1] = sums[k]+row
        mask = bytearray(b'0'*(w*h))
        for j in range(d,h-d):
            for i in range(d,w-d):
                a = (j-d)*(w+1)+i-d
                b = a+(2*d+1)*(w+1)
                if sums[b+2*d+1]-sums[b] == sums[a+2*d+1]-sums[a]:
                    mask[j*w+i] = 49
        self.mask = mask.decode()

    def cell(self, point):
        w,h,r,x,y = self.meta
        i,j = math.floor((point[0]-x)/r), math.floor((point[1]-y)/r)
        if not (0 <= i < w and 0 <= j < h and self.mask[j*w+i]=='1'):
            raise ValueError("位置在障碍、未知区或边界内")
        return i,j

    def route(self, pose, goals):
        w,h,r,x,y = self.meta
        start = self.cell(pose)
        path = []
        budget = 100000
        for goal in goals:
            end = self.cell(goal)
            queue = [(0,0,start)]
            prev, cost = {start:None}, {start:0}
            while queue:
                _,g,u = heapq.heappop(queue)
                budget -= 1
                if budget < 0:
                    raise ValueError("规划范围过大")
                if u == end:
                    break
                if g != cost[u]:
                    continue
                i,j = u
                for a,b in ((i+1,j),(i-1,j),(i,j+1),(i,j-1)):
                    v = a,b
                    if self.mask[b*w+a]=='1' and g+1 < cost.get(v,math.inf):
                        prev[v],cost[v] = u,g+1
                        heapq.heappush(queue,(g+1+abs(a-end[0])+abs(b-end[1]),g+1,v))
            else:
                raise ValueError("航点不可达")
            part = []
            while u != start:
                i,j = u
                part.append([x+(i+.5)*r,y+(j+.5)*r])
                u = prev[u]
            path.extend(reversed(part))
            start = end
        if not path or len(path)>5000:
            raise ValueError("路线过短或过长")
        return path


class Pilot:
    def __init__(self, sim=True):
        self.sim = sim
        self.pose = [1.1,1.1,0.]
        self.grid = None
        self.cloud = []
        self.rev = secrets.token_hex(8)
        self.health = {}
        self.state = '待机'
        self.plan = None
        self.owner = None
        self.path = []
        self.trace = []
        self.manual = None
        self.deadline = 0
        if sim:
            data = [int(i%60 in range(26,31) and i//60<28) for i in range(2400)]
            self.grid = Grid(60,40,.2,0,0,data,.3)
            self.cloud = [[(i%60+.5)*.2,(i//60+.5)*.2,z*.1]
                          for i,v in enumerate(data) if v for z in range(15)]

    def ready(self):
        return self.sim or (self.grid is not None and all(clock()-self.health.get(k,-10)<.3
                                             for k in ('pose','permit','scan')))

    def stop(self, reason):
        self.plan = self.owner = self.manual = None
        self.path = []
        self.state = reason

    def command(self, op, body):
        now = clock()
        if op == 'stop':
            self.stop('已取消')
            return {}
        if self.owner and (now >= self.deadline or not self.ready()):
            self.stop('保护停止')
        if not self.ready() or body.get('rev') != self.rev:
            raise ValueError("请检查地图、定位、扫描与底盘许可")
        if op == 'preview' and not self.owner:
            goals = body['goals']
            if not isinstance(goals,list) or not 1 <= len(goals) <= 20:
                raise ValueError("请选择 1–20 个航点")
            path = self.grid.route(self.pose, goals)
            key = secrets.token_hex(16)
            self.plan = key,path.copy(),self.pose[:],clock()+15
            return dict(key=key,path=path)
        key = body.get('key')
        if op == 'start' and self.plan and key == self.plan[0] and not self.owner:
            _,path,origin,expires = self.plan
            if now >= expires or self.grid.cell(origin)!=self.grid.cell(self.pose):
                raise ValueError("请重新预览")
            self.owner,self.path,self.plan = key,path.copy(),None
            self.trace = []
            self.deadline = now+.8
            self.state = '巡线中'
        elif op == 'beat' and key and key == self.owner:
            self.deadline = now+.8
        else:
            raise ValueError("任务已失效或车辆忙")
        return {}

    def tick(self, dt):
        zero = (0.,0.,0.)
        if not self.owner:
            return zero
        if clock() >= self.deadline or not self.ready():
            self.stop('保护停止')
            return zero
        x,y,yaw = self.pose
        if not self.trace or math.dist(self.trace[-1],[x,y])>.04:
            self.trace.append([x,y])
        while self.path and math.dist(self.path[0],[x,y])<min(.05,self.grid.meta[2]*.35):
            self.path.pop(0)
        if not self.path:
            self.stop('已到达')
            return zero
        tx,ty = self.path[0]
        dx,dy = tx-x,ty-y
        dist = math.hypot(dx,dy)
        if dist > 2*self.grid.meta[2]:
            self.stop('偏离路线')
            return zero
        gain = min(3.,(.95 if self.sim else .12)/dist)
        if self.sim:
            self.pose = [x+gain*dx*dt,y+gain*dy*dt,yaw]
        c,s = math.cos(yaw),math.sin(yaw)
        return gain*(dx*c+dy*s),gain*(dy*c-dx*s),0.


class Handler(BaseHTTPRequestHandler):
    def reply(self, data, mime='application/json', status=200):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == '/':
            self.reply(Path(__file__).with_name('index.html').read_bytes(),'text/html; charset=utf-8')
        else:
            self.send_error(404)

    def do_POST(self):
        if not secrets.compare_digest(self.headers.get('Authorization','').encode(),auth):
            return self.reply(b'{}',status=403)
        try:
            n = int(self.headers['Content-Length'])
            if not 0<n<=8192:
                raise ValueError("请求长度异常")
            body = json.loads(self.rfile.read(n))
            with lock:
                if self.path == '/state':
                    result = dict(mine=bool(p.owner and p.owner==body.get('key')),sim=p.sim,ready=bool(p.ready()),state=p.state,pose=p.pose[:],
                                  rev=p.rev,path=p.path[:],trace=p.trace[-2000:])
                    if p.grid and body.get('rev')!=p.rev:
                        result.update(meta=p.grid.meta,mask=p.grid.mask)
                    if body.get('cloud'):
                        result.update(cloud=p.cloud)
                else:
                    result = p.command(self.path[1:],body)
            self.reply(json.dumps(result,allow_nan=False).encode())
        except (ValueError,KeyError,TypeError,IndexError,OverflowError,AttributeError) as e:
            self.reply(json.dumps(dict(error=str(e))).encode(),status=400)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--ros',action='store_true')
    parser.add_argument('--margin',type=float)
    args = parser.parse_args()
    p = Pilot(not args.ros)
    token = secrets.token_urlsafe(18)
    auth = ('Bearer '+token).encode()
    server = ThreadingHTTPServer(('127.0.0.1',8091),Handler)
    print('http://127.0.0.1:8091/  配对码',token,flush=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    if args.ros:
        from bridge import run
        run(p,lock,Grid,args.margin)
    else:
        while True:
            time.sleep(.04)
            with lock:
                p.tick(.04)
