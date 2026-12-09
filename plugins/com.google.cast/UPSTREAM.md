Written after Home Assistant's `cast` integration and the public Cast v2
channel (length-prefixed protobuf CastMessage, JSON on the connection,
heartbeat, receiver and media namespaces). Volume, mute, play, pause, stop
and launching the default media receiver are included. An http or https
address is loaded with LOAD on that receiver; the type comes from the
address ending, or from the caller. A speaker group reports its members on
the multizone namespace; each member's volume is SET_DEVICE_VOLUME.
No upstream code is copied.
