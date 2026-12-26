"""Optional ROS 1 adapter. Only publishes requests to an external interlock."""
import math
import secrets
import time


def run(p, lock, Grid, margin):
    import rospy as ros
    import tf2_ros
    from geometry_msgs.msg import TwistStamped
    from nav_msgs.msg import OccupancyGrid
    from sensor_msgs.msg import PointCloud2, LaserScan
    from sensor_msgs.point_cloud2 import read_points
    from std_msgs.msg import Bool

    if not margin or not 0 < margin <= 1:
        raise ValueError('请设置 --margin 车体外接半径加安全余量（米）')
    ros.init_node('roveplot')
    tf = tf2_ros.Buffer()
    listener = tf2_ros.TransformListener(tf)
    pub = ros.Publisher('/roveplot/request', TwistStamped, queue_size=1)

    def fresh(msg):
        return 0 <= (ros.Time.now()-msg.header.stamp).to_sec() < .25

    def grid(msg):
        m = msg.info
        q = m.origin.orientation
        pos = m.origin.position
        with lock:
            p.stop('地图更新')
            p.grid = None
            p.rev = secrets.token_hex(8)
        if msg.header.frame_id != 'map' or not (abs(q.w)> .999999 and max(abs(q.x),abs(q.y),abs(q.z))<1e-6):
            return
        g = Grid(m.width,m.height,m.resolution,pos.x,pos.y,msg.data,margin)
        with lock:
            p.grid = g
            p.rev = secrets.token_hex(8)

    def cloud(msg):
        if msg.header.frame_id != 'map':
            return
        voxels = {}
        for pt in read_points(msg,field_names=('x','y','z'),skip_nans=True):
            if all(math.isfinite(v) for v in pt):
                voxels[tuple(int(v*10) for v in pt)] = [round(v,2) for v in pt]
        points = list(voxels.values())
        with lock:
            p.cloud = points[::max(1,math.ceil(len(points)/15000))]

    def health(name, ok):
        with lock:
            p.health[name] = time.monotonic() if ok else -10
            if not ok and p.owner:
                p.stop('联锁中断')

    ros.Subscriber('/map',OccupancyGrid,grid,queue_size=1)
    ros.Subscriber('/cloud_map',PointCloud2,cloud,queue_size=1,buff_size=33554432)
    ros.Subscriber('/roveplot/permitted',Bool,lambda m: health('permit',m.data),queue_size=1)
    ros.Subscriber('/scan',LaserScan,lambda m: health('scan',fresh(m) and any(
        m.range_min <= z <= m.range_max and math.isfinite(z) for z in m.ranges)),queue_size=1)
    while not ros.is_shutdown():
        out = TwistStamped()
        out.header.frame_id = 'base_link'
        out.header.stamp = ros.Time.now()
        try:
            t = tf.lookup_transform('map','base_link',ros.Time(0))
            v,q = t.transform.translation,t.transform.rotation
            pose = [v.x,v.y,math.atan2(2*(q.w*q.z+q.x*q.y),1-2*(q.y*q.y+q.z*q.z))]
            with lock:
                ok = fresh(t) and all(map(math.isfinite,pose))
                if ok:
                    p.pose = pose
                    if p.owner:
                        p.grid.cell(pose)
                health('pose',ok)
        except (tf2_ros.TransformException,ValueError):
            health('pose',False)
        with lock:
            out.twist.linear.x,out.twist.linear.y,out.twist.angular.z = p.tick(.04)
            pub.publish(out)
        time.sleep(.04)
