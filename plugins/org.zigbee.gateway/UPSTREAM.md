Written after Home Assistant's `zha` integration and Silicon Labs' UART
Gateway Protocol Reference. This slice resets the ASH link, reads the EZSP version, resumes a saved
network, forms one on channel 15, and opens or closes joining. A ZDO
device announce is stored with the account, and Toggle sends an On/Off
cluster command to endpoint 1. Other clusters are parsed but not shown.
The network key stays in the coordinator. No upstream code is copied.
