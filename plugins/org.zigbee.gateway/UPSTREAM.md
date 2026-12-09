Written after Home Assistant's `zha` integration and Silicon Labs' UART
Gateway Protocol Reference. This slice resets the ASH link, reads the EZSP version, resumes a saved
network, forms one on channel 15, and opens or closes joining. A ZDO
device announce is stored with the account. The page reads On/Off, level,
color, temperature, humidity, occupancy, IAS zone and power, and shows
whatever comes back. The current network key, its sequence and frame
counter, and the PAN are saved in the account. The page does not show the key.
A LAN coordinator (SLZB-06M and the same mDNS types ZHA lists) is the same
byte stream on TCP, port 6638 unless the service advertises another port.
A Z-Stack coordinator is identified with SYS_PING and SYS_VERSION, then
started with ZDO_STARTUP_FROM_APP. Endpoint 1 is registered, end-device
announcements are listed, and On/Off and the other clusters go out as
AF_DATA_REQUEST. Once the stick is a coordinator, router, or end device,
SYS_OSAL_NV_READ reads item 0x003A (sequence byte, then 16 key bytes),
PAN item 0x0083, and item 0x0082 for the frame counter after that key. ZDO_MGMT_PERMIT_JOIN_REQ opens joining on this coordinator
for 180 seconds, or closes it. ConBee has no matching duration command in
protocol 1.22. A ConBee is identified with VERSION; DEVICE_STATE reads
the network and CHANGE_NETWORK_STATE asks it to connect. Indications are
read with APS_DATA_INDICATION and sent with APS_DATA_REQUEST. When the
network is connected, READ_PARAMETER reads the network key (0x18), PAN,
channel, extended PAN, and frame counter. The key is saved and not shown.
ConBee I (USB 1cf1:0030) is opened at 38400 baud; later ConBee sticks stay
at 115200. When discovery opened this page for one serial port (`ha.serial`),
that port is opened at the baud for its USB ids. No upstream code is copied.
