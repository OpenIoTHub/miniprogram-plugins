Written after Home Assistant's `zha` integration and Silicon Labs' UART
Gateway Protocol Reference. This slice resets the ASH link, reads the EZSP version, resumes a saved
network, forms one on channel 15, and opens or closes joining. A ZDO
device announce is stored with the account. The page reads On/Off, level,
color, temperature, humidity, occupancy, IAS zone and power, and shows
whatever comes back. The current network key, its sequence and frame
counter, and the PAN are saved in the account. The page does not show the key.
A LAN coordinator (SLZB-06M and the same mDNS types ZHA lists) is the same
byte stream on TCP, port 6638 unless the service advertises another port.
A Z-Stack coordinator is identified with SYS_PING and SYS_VERSION. A ConBee
is identified with the deCONZ VERSION command. Forming either network is
not included. ConBee I (USB 1cf1:0030) is opened at 38400 baud; later
ConBee sticks stay at 115200. No upstream code is copied.
