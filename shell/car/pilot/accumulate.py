"""Accumulate registered XYZ scans in map frame. Restart on map reset."""
import math
import rospy
from sensor_msgs.msg import PointCloud2
from sensor_msgs.point_cloud2 import read_points, create_cloud_xyz32

voxels = {}
last = -1.


def scan(msg):
    global last
    if msg.header.frame_id != 'map':
        rospy.logwarn_throttle(5,'Expected registered points in map')
        return
    for p in read_points(msg,field_names=('x','y','z'),skip_nans=True):
        if all(math.isfinite(v) for v in p):
            key = tuple(math.floor(v/.08) for v in p)
            if len(voxels)<150000 or key in voxels:
                voxels[key] = p
    now = rospy.get_time()
    if now-last>=1:
        output.publish(create_cloud_xyz32(msg.header,list(voxels.values())))
        last = now


rospy.init_node('roveplot_accumulator')
output = rospy.Publisher('/cloud_map',PointCloud2,queue_size=1,latch=True)
rospy.Subscriber('/registered_points',PointCloud2,scan,queue_size=1,buff_size=16777216)
rospy.spin()
