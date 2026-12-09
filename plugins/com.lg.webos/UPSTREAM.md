Written after Home Assistant's `webostv` integration and the public SSAP
channel. Pairing uses the long-published sample registration; a TV that
rejects that certificate as blacklisted is registered again without the
signature. Volume, mute, playback, inputs and apps are included. While the TV is on,
`connectionmanager/getinfo` stores a MAC address. Power on sends a
Wake-on-LAN packet to 255.255.255.255 port 9. No upstream code is copied.
