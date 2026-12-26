#!/bin/sh
uname -m
for f in /proc/device-tree/model /proc/device-tree/compatible /etc/nv_tegra_release /etc/os-release; do
  if test -r "$f"; then echo "$f"; tr '\000' '\n' < "$f"; echo; fi
done
ls -d /opt/ros/* /dev/ttyUSB* /dev/ttyACM* /sys/class/net/can* 2>/dev/null || :
