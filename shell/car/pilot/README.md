# 巡野 · 室内麦轮联调版

在 Ubuntu 20.04 上用系统 Python 3.8+。Android 端从指定 HTTPS 车端加载同一套页面。仅限隔离测试网络、单人单车。旧 serve 命令和云容器仍为只读空壳。

## 无硬件试用

在本目录执行以下命令。AppImage 可分别用 probe 和 pilot 子命令。

```sh
sh probe.sh
python3 pilot.py
```

本机打开 http://127.0.0.1:8091 ，输入终端随机配对码。手机端使用受信任证书的 HTTPS 反向代理，独占域名根路径，转发到该回环地址，禁止公网开放。示例 Caddyfile 如下，替换为内网实际域名并配置手机信任的证书。

```
robot.example.com {
    reverse_proxy 127.0.0.1:8091
}
```

切换俯视，点击浅绿区域，预览后 15 秒内确认。仿真地图中部有隔墙，选右下方可看到绕行。航点吸附到栅格中心。仅支持平地、固定朝向全向平移。单元测试用 python3 -m unittest，Node 18+ 下运行 node smoke.cjs 检查前端逻辑和 HTTP 流程，画布使用替身。

## 可选 ROS 1 Noetic 接入

先检查 probe 输出并加载已有 ROS 环境。需要 rospy、tf2_ros、sensor_msgs、geometry_msgs、nav_msgs、std_msgs。未检测到 ROS 时只运行仿真。不要将仿真服务接入电机。

- 启动厂家驱动、定位、建图。已有 /cloud_map 时直接使用。否则运行 python3 accumulate.py 或 AppImage accumulate 汇集 /registered_points。输入必须是已按采集时刻配准到 map 的 PointCloud2。8 cm 体素，最多 15 万格，手机最多显示 1.5 万点。仅内存保存，地图切换或回环修正后需重新生成。原始雷达帧不能直接使用。
- 在本目录运行 python3 pilot.py --ros --margin "$CLEARANCE" 或 AppImage pilot --ros --margin "$CLEARANCE"。按实测车体外接半径加安全余量设置 CLEARANCE（米）。订阅固定 /map 占据栅格，原点无旋转，未知区域封闭，更新地图取消任务。需要 map 到 base_link 的动态 TF、/scan LaserScan、外部 /roveplot/permitted Bool 连续有效。三者超时 300 ms，手机续约超时 800 ms。ROS 时钟与传感器须同步。
- 仅输出 /roveplot/request TwistStamped，单位 m/s、rad/s，车体 x 前 y 左。需独立安全监督器检查定位置信度、实时障碍、急停、限速与底盘反馈，持续发布许可并对请求执行超时归零。禁止固定发布 true 或直连电机。先用断电台架检查。停止任务仅撤销请求，无法确认实际制动。
- wheels 为 X 布局逆解参考，顺序左前、右前、左后、右后。尚未接入厂家电机协议。没有在线动态绕障、原始点云 SLAM、实时视频、手动遥控和云远控。需补充主板识别结果、底盘 SDK、轮径轮距与传感器信息再联调。
