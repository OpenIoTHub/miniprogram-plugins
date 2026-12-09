Written after Home Assistant's `zha` integration and Silicon Labs' UART
Gateway Protocol Reference. This slice resets the ASH link, reads the EZSP version, resumes a saved
network, forms one on channel 15, and opens or closes joining. ZCL and the
device list are not included. The network key stays in the coordinator. No upstream code is copied.
