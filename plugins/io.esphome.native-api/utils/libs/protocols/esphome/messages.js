// The messages of ESPHome's native API that this library speaks, after
// api.proto of aioesphomeapi 46.30.0 (the version Home Assistant 64337aea
// pins). A field is [number, name, type, flags]: the name is the proto
// field name in camelCase, the type a protobuf scalar, 'enum' or a nested
// message of TYPES; flags 'r' repeated, 'p' packed when encoded.
// Messages that are not here (voice assistant, Z-Wave and serial proxies,
// infrared, wizard, …) are skipped when they arrive.

'use strict';

/** The three fields every ListEntities…Response starts with, then `rest`. */
function entity(rest) {
  return [[1, 'objectId', 'string'], [2, 'key', 'fixed32'], [3, 'name', 'string']].concat(rest);
}

var TYPES = {
  AreaInfo: [[1, 'areaId', 'uint32'], [2, 'name', 'string']],
  DeviceInfo: [[1, 'deviceId', 'uint32'], [2, 'name', 'string'], [3, 'areaId', 'uint32'], [4, 'relation', 'enum']],
  SerialProxyInfo: [[1, 'name', 'string'], [2, 'portType', 'enum'], [3, 'configuredLineStates', 'uint32']],
  BluetoothProxyCapabilities: [[1, 'featureFlags', 'uint32'], [2, 'macAddress', 'string']],
  VoiceAssistantCapabilities: [[1, 'featureFlags', 'uint32']],
  ZWaveProxyCapabilities: [[1, 'featureFlags', 'uint32'], [2, 'homeId', 'uint32']],
  ListEntitiesServicesArgument: [
    [1, 'name', 'string'], [2, 'type', 'enum'], [3, 'description', 'string'], [4, 'example', 'string'],
    [5, 'optional', 'bool'], [6, 'defaultValue', 'string'],
  ],
  ExecuteServiceArgument: [
    [1, 'bool', 'bool'], [2, 'legacyInt', 'int32'], [3, 'float', 'float'], [4, 'string', 'string'], [5, 'int', 'sint32'],
    [6, 'boolArray', 'bool', 'r'], [7, 'intArray', 'sint32', 'r'], [8, 'floatArray', 'float', 'r'], [9, 'stringArray', 'string', 'r'],
  ],
  MediaPlayerSupportedFormat: [
    [1, 'format', 'string'], [2, 'sampleRate', 'uint32'], [3, 'numChannels', 'uint32'], [4, 'purpose', 'enum'],
    [5, 'sampleBytes', 'uint32'], [6, 'bitrate', 'uint32'],
  ],
  BluetoothLERawAdvertisement: [[1, 'address', 'uint64'], [2, 'rssi', 'sint32'], [3, 'addressType', 'uint32'], [4, 'data', 'bytes']],
  BluetoothGATTDescriptor: [[1, 'uuid', 'uint64', 'r'], [2, 'handle', 'uint32'], [3, 'shortUuid', 'uint32']],
  BluetoothGATTCharacteristic: [
    [1, 'uuid', 'uint64', 'r'], [2, 'handle', 'uint32'], [3, 'properties', 'uint32'],
    [4, 'descriptors', 'BluetoothGATTDescriptor', 'r'], [5, 'shortUuid', 'uint32'],
  ],
  BluetoothGATTService: [
    [1, 'uuid', 'uint64', 'r'], [2, 'handle', 'uint32'], [3, 'characteristics', 'BluetoothGATTCharacteristic', 'r'],
    [4, 'shortUuid', 'uint32'],
  ],
};

var LIST = [
  // ------------------------------------------------------------- connection
  [1, 'HelloRequest', [[1, 'clientInfo', 'string'], [2, 'apiVersionMajor', 'uint32'], [3, 'apiVersionMinor', 'uint32'], [4, 'outgoingConnectionTarget', 'bool']]],
  [2, 'HelloResponse', [[1, 'apiVersionMajor', 'uint32'], [2, 'apiVersionMinor', 'uint32'], [3, 'serverInfo', 'string'], [4, 'name', 'string']]],
  [5, 'DisconnectRequest', [[1, 'reason', 'enum']]],
  [6, 'DisconnectResponse', []],
  [7, 'PingRequest', []],
  [8, 'PingResponse', []],
  [9, 'DeviceInfoRequest', []],
  [10, 'DeviceInfoResponse', [
    [1, 'usesPassword', 'bool'], [2, 'name', 'string'], [3, 'macAddress', 'string'], [4, 'esphomeVersion', 'string'],
    [5, 'compilationTime', 'string'], [6, 'model', 'string'], [7, 'hasDeepSleep', 'bool'], [8, 'projectName', 'string'],
    [9, 'projectVersion', 'string'], [10, 'webserverPort', 'uint32'], [11, 'legacyBluetoothProxyVersion', 'uint32'],
    [12, 'manufacturer', 'string'], [13, 'friendlyName', 'string'], [14, 'legacyVoiceAssistantVersion', 'uint32'],
    [15, 'bluetoothProxyFeatureFlags', 'uint32'], [16, 'suggestedArea', 'string'], [17, 'voiceAssistantFeatureFlags', 'uint32'],
    [18, 'bluetoothMacAddress', 'string'], [19, 'apiEncryptionSupported', 'bool'], [20, 'devices', 'DeviceInfo', 'r'],
    [21, 'areas', 'AreaInfo', 'r'], [22, 'area', 'AreaInfo'], [23, 'zwaveProxyFeatureFlags', 'uint32'],
    [24, 'zwaveHomeId', 'uint32'], [25, 'serialProxies', 'SerialProxyInfo', 'r'], [26, 'apiEncryptionProvisionable', 'bool'],
    [27, 'apiOutgoingConnectionSupported', 'bool'],
  ]],
  [149, 'DeviceCapabilitiesRequest', []],
  [150, 'DeviceCapabilitiesResponse', [
    [1, 'bluetoothProxy', 'BluetoothProxyCapabilities'], [2, 'voiceAssistant', 'VoiceAssistantCapabilities'],
    [3, 'zwaveProxy', 'ZWaveProxyCapabilities'], [4, 'serialProxies', 'SerialProxyInfo', 'r'],
  ]],
  [11, 'ListEntitiesRequest', []],
  [19, 'ListEntitiesDoneResponse', []],
  [20, 'SubscribeStatesRequest', []],
  [28, 'SubscribeLogsRequest', [[1, 'level', 'enum'], [2, 'dumpConfig', 'bool']]],
  [29, 'SubscribeLogsResponse', [[1, 'level', 'enum'], [3, 'message', 'bytes']]],
  [36, 'GetTimeRequest', []],
  [37, 'GetTimeResponse', [[1, 'epochSeconds', 'fixed32'], [2, 'timezone', 'string']]],
  [124, 'NoiseEncryptionSetKeyRequest', [[1, 'key', 'bytes']]],
  [125, 'NoiseEncryptionSetKeyResponse', [[1, 'success', 'bool']]],

  // ---------------------------------------------------------------- actions
  [41, 'ListEntitiesServicesResponse', [
    [1, 'name', 'string'], [2, 'key', 'fixed32'], [3, 'args', 'ListEntitiesServicesArgument', 'r'],
    [4, 'supportsResponse', 'enum'], [5, 'description', 'string'],
  ]],
  [42, 'ExecuteServiceRequest', [[1, 'key', 'fixed32'], [2, 'args', 'ExecuteServiceArgument', 'r'], [3, 'callId', 'uint32'], [4, 'returnResponse', 'bool']]],
  [131, 'ExecuteServiceResponse', [[1, 'callId', 'uint32'], [2, 'success', 'bool'], [3, 'errorMessage', 'string'], [4, 'responseData', 'bytes']]],

  // --------------------------------------------------------------- entities
  [12, 'ListEntitiesBinarySensorResponse', entity([
    [5, 'deviceClass', 'string'], [6, 'isStatusBinarySensor', 'bool'], [7, 'disabledByDefault', 'bool'], [8, 'icon', 'string'],
    [9, 'entityCategory', 'enum'], [10, 'deviceId', 'uint32'],
  ])],
  [21, 'BinarySensorStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],

  [13, 'ListEntitiesCoverResponse', entity([
    [5, 'assumedState', 'bool'], [6, 'supportsPosition', 'bool'], [7, 'supportsTilt', 'bool'], [8, 'deviceClass', 'string'],
    [9, 'disabledByDefault', 'bool'], [10, 'icon', 'string'], [11, 'entityCategory', 'enum'], [12, 'supportsStop', 'bool'],
    [13, 'deviceId', 'uint32'], [14, 'supportsStopTilt', 'bool'], [15, 'supportsToggle', 'bool'],
  ])],
  [22, 'CoverStateResponse', [
    [1, 'key', 'fixed32'], [2, 'legacyState', 'enum'], [3, 'position', 'float'], [4, 'tilt', 'float'],
    [5, 'currentOperation', 'enum'], [6, 'deviceId', 'uint32'],
  ]],
  [30, 'CoverCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasLegacyCommand', 'bool'], [3, 'legacyCommand', 'enum'], [4, 'hasPosition', 'bool'],
    [5, 'position', 'float'], [6, 'hasTilt', 'bool'], [7, 'tilt', 'float'], [8, 'stop', 'bool'], [9, 'deviceId', 'uint32'],
    [10, 'stopTilt', 'bool'], [11, 'toggle', 'bool'],
  ]],

  [14, 'ListEntitiesFanResponse', entity([
    [5, 'supportsOscillation', 'bool'], [6, 'supportsSpeed', 'bool'], [7, 'supportsDirection', 'bool'],
    [8, 'supportedSpeedCount', 'int32'], [9, 'disabledByDefault', 'bool'], [10, 'icon', 'string'], [11, 'entityCategory', 'enum'],
    [12, 'supportedPresetModes', 'string', 'r'], [13, 'deviceId', 'uint32'],
  ])],
  [23, 'FanStateResponse', [
    [1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'oscillating', 'bool'], [4, 'speed', 'enum'], [5, 'direction', 'enum'],
    [6, 'speedLevel', 'int32'], [7, 'presetMode', 'string'], [8, 'deviceId', 'uint32'],
  ]],
  [31, 'FanCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasState', 'bool'], [3, 'state', 'bool'], [4, 'hasSpeed', 'bool'], [5, 'speed', 'enum'],
    [6, 'hasOscillating', 'bool'], [7, 'oscillating', 'bool'], [8, 'hasDirection', 'bool'], [9, 'direction', 'enum'],
    [10, 'hasSpeedLevel', 'bool'], [11, 'speedLevel', 'int32'], [12, 'hasPresetMode', 'bool'], [13, 'presetMode', 'string'],
    [14, 'deviceId', 'uint32'],
  ]],

  [15, 'ListEntitiesLightResponse', entity([
    [5, 'legacySupportsBrightness', 'bool'], [6, 'legacySupportsRgb', 'bool'], [7, 'legacySupportsWhiteValue', 'bool'],
    [8, 'legacySupportsColorTemperature', 'bool'], [9, 'minMireds', 'float'], [10, 'maxMireds', 'float'],
    [11, 'effects', 'string', 'r'], [12, 'supportedColorModes', 'enum', 'r'], [13, 'disabledByDefault', 'bool'],
    [14, 'icon', 'string'], [15, 'entityCategory', 'enum'], [16, 'deviceId', 'uint32'],
  ])],
  [24, 'LightStateResponse', [
    [1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'brightness', 'float'], [4, 'red', 'float'], [5, 'green', 'float'],
    [6, 'blue', 'float'], [7, 'white', 'float'], [8, 'colorTemperature', 'float'], [9, 'effect', 'string'],
    [10, 'colorBrightness', 'float'], [11, 'colorMode', 'enum'], [12, 'coldWhite', 'float'], [13, 'warmWhite', 'float'],
    [14, 'deviceId', 'uint32'],
  ]],
  [32, 'LightCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasState', 'bool'], [3, 'state', 'bool'], [4, 'hasBrightness', 'bool'], [5, 'brightness', 'float'],
    [6, 'hasRgb', 'bool'], [7, 'red', 'float'], [8, 'green', 'float'], [9, 'blue', 'float'], [10, 'hasWhite', 'bool'],
    [11, 'white', 'float'], [12, 'hasColorTemperature', 'bool'], [13, 'colorTemperature', 'float'],
    [14, 'hasTransitionLength', 'bool'], [15, 'transitionLength', 'uint32'], [16, 'hasFlashLength', 'bool'],
    [17, 'flashLength', 'uint32'], [18, 'hasEffect', 'bool'], [19, 'effect', 'string'], [20, 'hasColorBrightness', 'bool'],
    [21, 'colorBrightness', 'float'], [22, 'hasColorMode', 'bool'], [23, 'colorMode', 'enum'], [24, 'hasColdWhite', 'bool'],
    [25, 'coldWhite', 'float'], [26, 'hasWarmWhite', 'bool'], [27, 'warmWhite', 'float'], [28, 'deviceId', 'uint32'],
  ]],

  [16, 'ListEntitiesSensorResponse', entity([
    [5, 'icon', 'string'], [6, 'unitOfMeasurement', 'string'], [7, 'accuracyDecimals', 'int32'], [8, 'forceUpdate', 'bool'],
    [9, 'deviceClass', 'string'], [10, 'stateClass', 'enum'], [11, 'legacyLastResetType', 'enum'],
    [12, 'disabledByDefault', 'bool'], [13, 'entityCategory', 'enum'], [14, 'deviceId', 'uint32'],
  ])],
  [25, 'SensorStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'float'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],

  [17, 'ListEntitiesSwitchResponse', entity([
    [5, 'icon', 'string'], [6, 'assumedState', 'bool'], [7, 'disabledByDefault', 'bool'], [8, 'entityCategory', 'enum'],
    [9, 'deviceClass', 'string'], [10, 'deviceId', 'uint32'],
  ])],
  [26, 'SwitchStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'deviceId', 'uint32'], [4, 'missingState', 'bool']]],
  [33, 'SwitchCommandRequest', [[1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'deviceId', 'uint32']]],

  [18, 'ListEntitiesTextSensorResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceClass', 'string'],
    [9, 'deviceId', 'uint32'],
  ])],
  [27, 'TextSensorStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'string'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],

  [43, 'ListEntitiesCameraResponse', entity([
    [5, 'disabledByDefault', 'bool'], [6, 'icon', 'string'], [7, 'entityCategory', 'enum'], [8, 'deviceId', 'uint32'],
  ])],

  [46, 'ListEntitiesClimateResponse', entity([
    [5, 'supportsCurrentTemperature', 'bool'], [6, 'supportsTwoPointTargetTemperature', 'bool'],
    [7, 'supportedModes', 'enum', 'r'], [8, 'visualMinTemperature', 'float'], [9, 'visualMaxTemperature', 'float'],
    [10, 'visualTargetTemperatureStep', 'float'], [11, 'legacySupportsAway', 'bool'], [12, 'supportsAction', 'bool'],
    [13, 'supportedFanModes', 'enum', 'r'], [14, 'supportedSwingModes', 'enum', 'r'],
    [15, 'supportedCustomFanModes', 'string', 'r'], [16, 'supportedPresets', 'enum', 'r'],
    [17, 'supportedCustomPresets', 'string', 'r'], [18, 'disabledByDefault', 'bool'], [19, 'icon', 'string'],
    [20, 'entityCategory', 'enum'], [21, 'visualCurrentTemperatureStep', 'float'], [22, 'supportsCurrentHumidity', 'bool'],
    [23, 'supportsTargetHumidity', 'bool'], [24, 'visualMinHumidity', 'float'], [25, 'visualMaxHumidity', 'float'],
    [26, 'deviceId', 'uint32'], [27, 'featureFlags', 'uint32'], [28, 'temperatureUnit', 'enum'],
  ])],
  [47, 'ClimateStateResponse', [
    [1, 'key', 'fixed32'], [2, 'mode', 'enum'], [3, 'currentTemperature', 'float'], [4, 'targetTemperature', 'float'],
    [5, 'targetTemperatureLow', 'float'], [6, 'targetTemperatureHigh', 'float'], [7, 'unusedLegacyAway', 'bool'],
    [8, 'action', 'enum'], [9, 'fanMode', 'enum'], [10, 'swingMode', 'enum'], [11, 'customFanMode', 'string'],
    [12, 'preset', 'enum'], [13, 'customPreset', 'string'], [14, 'currentHumidity', 'float'], [15, 'targetHumidity', 'float'],
    [16, 'deviceId', 'uint32'], [17, 'missingState', 'bool'],
  ]],
  [48, 'ClimateCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasMode', 'bool'], [3, 'mode', 'enum'], [4, 'hasTargetTemperature', 'bool'],
    [5, 'targetTemperature', 'float'], [6, 'hasTargetTemperatureLow', 'bool'], [7, 'targetTemperatureLow', 'float'],
    [8, 'hasTargetTemperatureHigh', 'bool'], [9, 'targetTemperatureHigh', 'float'], [10, 'unusedHasLegacyAway', 'bool'],
    [11, 'unusedLegacyAway', 'bool'], [12, 'hasFanMode', 'bool'], [13, 'fanMode', 'enum'], [14, 'hasSwingMode', 'bool'],
    [15, 'swingMode', 'enum'], [16, 'hasCustomFanMode', 'bool'], [17, 'customFanMode', 'string'], [18, 'hasPreset', 'bool'],
    [19, 'preset', 'enum'], [20, 'hasCustomPreset', 'bool'], [21, 'customPreset', 'string'], [22, 'hasTargetHumidity', 'bool'],
    [23, 'targetHumidity', 'float'], [24, 'deviceId', 'uint32'],
  ]],

  [132, 'ListEntitiesWaterHeaterResponse', [
    [1, 'objectId', 'string'], [2, 'key', 'fixed32'], [3, 'name', 'string'], [4, 'icon', 'string'],
    [5, 'disabledByDefault', 'bool'], [6, 'entityCategory', 'enum'], [7, 'deviceId', 'uint32'], [8, 'minTemperature', 'float'],
    [9, 'maxTemperature', 'float'], [10, 'targetTemperatureStep', 'float'], [11, 'supportedModes', 'enum', 'r'],
    [12, 'supportedFeatures', 'uint32'], [13, 'temperatureUnit', 'enum'],
  ]],
  [133, 'WaterHeaterStateResponse', [
    [1, 'key', 'fixed32'], [2, 'currentTemperature', 'float'], [3, 'targetTemperature', 'float'], [4, 'mode', 'enum'],
    [5, 'deviceId', 'uint32'], [6, 'state', 'uint32'], [7, 'targetTemperatureLow', 'float'], [8, 'targetTemperatureHigh', 'float'],
    [9, 'missingState', 'bool'],
  ]],
  [134, 'WaterHeaterCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasFields', 'uint32'], [3, 'mode', 'enum'], [4, 'targetTemperature', 'float'],
    [5, 'deviceId', 'uint32'], [6, 'state', 'uint32'], [7, 'targetTemperatureLow', 'float'], [8, 'targetTemperatureHigh', 'float'],
  ]],

  [49, 'ListEntitiesNumberResponse', entity([
    [5, 'icon', 'string'], [6, 'minValue', 'float'], [7, 'maxValue', 'float'], [8, 'step', 'float'],
    [9, 'disabledByDefault', 'bool'], [10, 'entityCategory', 'enum'], [11, 'unitOfMeasurement', 'string'], [12, 'mode', 'enum'],
    [13, 'deviceClass', 'string'], [14, 'deviceId', 'uint32'],
  ])],
  [50, 'NumberStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'float'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],
  [51, 'NumberCommandRequest', [[1, 'key', 'fixed32'], [2, 'state', 'float'], [3, 'deviceId', 'uint32']]],

  [52, 'ListEntitiesSelectResponse', entity([
    [5, 'icon', 'string'], [6, 'options', 'string', 'r'], [7, 'disabledByDefault', 'bool'], [8, 'entityCategory', 'enum'],
    [9, 'deviceId', 'uint32'],
  ])],
  [53, 'SelectStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'string'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],
  [54, 'SelectCommandRequest', [[1, 'key', 'fixed32'], [2, 'state', 'string'], [3, 'deviceId', 'uint32']]],

  [55, 'ListEntitiesSirenResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'tones', 'string', 'r'], [8, 'supportsDuration', 'bool'],
    [9, 'supportsVolume', 'bool'], [10, 'entityCategory', 'enum'], [11, 'deviceId', 'uint32'],
  ])],
  [56, 'SirenStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'bool'], [3, 'deviceId', 'uint32']]],
  [57, 'SirenCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasState', 'bool'], [3, 'state', 'bool'], [4, 'hasTone', 'bool'], [5, 'tone', 'string'],
    [6, 'hasDuration', 'bool'], [7, 'duration', 'uint32'], [8, 'hasVolume', 'bool'], [9, 'volume', 'float'],
    [10, 'deviceId', 'uint32'],
  ]],

  [58, 'ListEntitiesLockResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'assumedState', 'bool'],
    [9, 'supportsOpen', 'bool'], [10, 'requiresCode', 'bool'], [11, 'codeFormat', 'string'], [12, 'deviceId', 'uint32'],
  ])],
  [59, 'LockStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'enum'], [3, 'deviceId', 'uint32']]],
  [60, 'LockCommandRequest', [[1, 'key', 'fixed32'], [2, 'command', 'enum'], [3, 'hasCode', 'bool'], [4, 'code', 'string'], [5, 'deviceId', 'uint32']]],

  [61, 'ListEntitiesButtonResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceClass', 'string'],
    [9, 'deviceId', 'uint32'],
  ])],
  [62, 'ButtonCommandRequest', [[1, 'key', 'fixed32'], [2, 'deviceId', 'uint32']]],

  [63, 'ListEntitiesMediaPlayerResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'supportsPause', 'bool'],
    [9, 'supportedFormats', 'MediaPlayerSupportedFormat', 'r'], [10, 'deviceId', 'uint32'], [11, 'featureFlags', 'uint32'],
  ])],
  [64, 'MediaPlayerStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'enum'], [3, 'volume', 'float'], [4, 'muted', 'bool'], [5, 'deviceId', 'uint32']]],
  [65, 'MediaPlayerCommandRequest', [
    [1, 'key', 'fixed32'], [2, 'hasCommand', 'bool'], [3, 'command', 'enum'], [4, 'hasVolume', 'bool'], [5, 'volume', 'float'],
    [6, 'hasMediaUrl', 'bool'], [7, 'mediaUrl', 'string'], [8, 'hasAnnouncement', 'bool'], [9, 'announcement', 'bool'],
    [10, 'deviceId', 'uint32'],
  ]],

  [94, 'ListEntitiesAlarmControlPanelResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'supportedFeatures', 'uint32'],
    [9, 'requiresCode', 'bool'], [10, 'requiresCodeToArm', 'bool'], [11, 'deviceId', 'uint32'],
  ])],
  [95, 'AlarmControlPanelStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'enum'], [3, 'deviceId', 'uint32']]],
  [96, 'AlarmControlPanelCommandRequest', [[1, 'key', 'fixed32'], [2, 'command', 'enum'], [3, 'code', 'string'], [4, 'deviceId', 'uint32']]],

  [97, 'ListEntitiesTextResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'minLength', 'uint32'],
    [9, 'maxLength', 'uint32'], [10, 'pattern', 'string'], [11, 'mode', 'enum'], [12, 'deviceId', 'uint32'],
  ])],
  [98, 'TextStateResponse', [[1, 'key', 'fixed32'], [2, 'state', 'string'], [3, 'missingState', 'bool'], [4, 'deviceId', 'uint32']]],
  [99, 'TextCommandRequest', [[1, 'key', 'fixed32'], [2, 'state', 'string'], [3, 'deviceId', 'uint32']]],

  [100, 'ListEntitiesDateResponse', entity([[5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceId', 'uint32']])],
  [101, 'DateStateResponse', [[1, 'key', 'fixed32'], [2, 'missingState', 'bool'], [3, 'year', 'uint32'], [4, 'month', 'uint32'], [5, 'day', 'uint32'], [6, 'deviceId', 'uint32']]],
  [102, 'DateCommandRequest', [[1, 'key', 'fixed32'], [2, 'year', 'uint32'], [3, 'month', 'uint32'], [4, 'day', 'uint32'], [5, 'deviceId', 'uint32']]],
  [103, 'ListEntitiesTimeResponse', entity([[5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceId', 'uint32']])],
  [104, 'TimeStateResponse', [[1, 'key', 'fixed32'], [2, 'missingState', 'bool'], [3, 'hour', 'uint32'], [4, 'minute', 'uint32'], [5, 'second', 'uint32'], [6, 'deviceId', 'uint32']]],
  [105, 'TimeCommandRequest', [[1, 'key', 'fixed32'], [2, 'hour', 'uint32'], [3, 'minute', 'uint32'], [4, 'second', 'uint32'], [5, 'deviceId', 'uint32']]],
  [112, 'ListEntitiesDateTimeResponse', entity([[5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceId', 'uint32']])],
  [113, 'DateTimeStateResponse', [[1, 'key', 'fixed32'], [2, 'missingState', 'bool'], [3, 'epochSeconds', 'fixed32'], [4, 'deviceId', 'uint32']]],
  [114, 'DateTimeCommandRequest', [[1, 'key', 'fixed32'], [2, 'epochSeconds', 'fixed32'], [3, 'deviceId', 'uint32']]],

  [107, 'ListEntitiesEventResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceClass', 'string'],
    [9, 'eventTypes', 'string', 'r'], [10, 'deviceId', 'uint32'],
  ])],
  [108, 'EventResponse', [[1, 'key', 'fixed32'], [2, 'eventType', 'string'], [3, 'deviceId', 'uint32']]],

  [109, 'ListEntitiesValveResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceClass', 'string'],
    [9, 'assumedState', 'bool'], [10, 'supportsPosition', 'bool'], [11, 'supportsStop', 'bool'], [12, 'deviceId', 'uint32'],
  ])],
  [110, 'ValveStateResponse', [[1, 'key', 'fixed32'], [2, 'position', 'float'], [3, 'currentOperation', 'enum'], [4, 'deviceId', 'uint32']]],
  [111, 'ValveCommandRequest', [[1, 'key', 'fixed32'], [2, 'hasPosition', 'bool'], [3, 'position', 'float'], [4, 'stop', 'bool'], [5, 'deviceId', 'uint32']]],

  [116, 'ListEntitiesUpdateResponse', entity([
    [5, 'icon', 'string'], [6, 'disabledByDefault', 'bool'], [7, 'entityCategory', 'enum'], [8, 'deviceClass', 'string'],
    [9, 'deviceId', 'uint32'],
  ])],
  [117, 'UpdateStateResponse', [
    [1, 'key', 'fixed32'], [2, 'missingState', 'bool'], [3, 'inProgress', 'bool'], [4, 'hasProgress', 'bool'],
    [5, 'progress', 'float'], [6, 'currentVersion', 'string'], [7, 'latestVersion', 'string'], [8, 'title', 'string'],
    [9, 'releaseSummary', 'string'], [10, 'releaseUrl', 'string'], [11, 'deviceId', 'uint32'],
  ]],
  [118, 'UpdateCommandRequest', [[1, 'key', 'fixed32'], [2, 'command', 'enum'], [3, 'deviceId', 'uint32']]],

  // -------------------------------------------- Bluetooth proxy (for C1)
  [66, 'SubscribeBluetoothLEAdvertisementsRequest', [[1, 'flags', 'uint32']]],
  [87, 'UnsubscribeBluetoothLEAdvertisementsRequest', []],
  [93, 'BluetoothLERawAdvertisementsResponse', [[1, 'advertisements', 'BluetoothLERawAdvertisement', 'r']]],
  [68, 'BluetoothDeviceRequest', [[1, 'address', 'uint64'], [2, 'requestType', 'enum'], [3, 'hasAddressType', 'bool'], [4, 'addressType', 'uint32']]],
  [69, 'BluetoothDeviceConnectionResponse', [[1, 'address', 'uint64'], [2, 'connected', 'bool'], [3, 'mtu', 'uint32'], [4, 'error', 'int32']]],
  [70, 'BluetoothGATTGetServicesRequest', [[1, 'address', 'uint64']]],
  [71, 'BluetoothGATTGetServicesResponse', [[1, 'address', 'uint64'], [2, 'services', 'BluetoothGATTService', 'r']]],
  [72, 'BluetoothGATTGetServicesDoneResponse', [[1, 'address', 'uint64']]],
  [73, 'BluetoothGATTReadRequest', [[1, 'address', 'uint64'], [2, 'handle', 'uint32']]],
  [74, 'BluetoothGATTReadResponse', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'data', 'bytes']]],
  [75, 'BluetoothGATTWriteRequest', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'response', 'bool'], [4, 'data', 'bytes']]],
  [76, 'BluetoothGATTReadDescriptorRequest', [[1, 'address', 'uint64'], [2, 'handle', 'uint32']]],
  [77, 'BluetoothGATTWriteDescriptorRequest', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'data', 'bytes']]],
  [78, 'BluetoothGATTNotifyRequest', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'enable', 'bool']]],
  [79, 'BluetoothGATTNotifyDataResponse', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'data', 'bytes']]],
  [80, 'SubscribeBluetoothConnectionsFreeRequest', []],
  [81, 'BluetoothConnectionsFreeResponse', [[1, 'free', 'uint32'], [2, 'limit', 'uint32'], [3, 'allocated', 'uint64', 'r']]],
  [82, 'BluetoothGATTErrorResponse', [[1, 'address', 'uint64'], [2, 'handle', 'uint32'], [3, 'error', 'int32']]],
  [83, 'BluetoothGATTWriteResponse', [[1, 'address', 'uint64'], [2, 'handle', 'uint32']]],
  [84, 'BluetoothGATTNotifyResponse', [[1, 'address', 'uint64'], [2, 'handle', 'uint32']]],
  [85, 'BluetoothDevicePairingResponse', [[1, 'address', 'uint64'], [2, 'paired', 'bool'], [3, 'error', 'int32']]],
  [86, 'BluetoothDeviceUnpairingResponse', [[1, 'address', 'uint64'], [2, 'success', 'bool'], [3, 'error', 'int32']]],
  [88, 'BluetoothDeviceClearCacheResponse', [[1, 'address', 'uint64'], [2, 'success', 'bool'], [3, 'error', 'int32']]],
  [126, 'BluetoothScannerStateResponse', [[1, 'state', 'enum'], [2, 'mode', 'enum'], [3, 'configuredMode', 'enum']]],
  [127, 'BluetoothScannerSetModeRequest', [[1, 'mode', 'enum']]],
  [145, 'BluetoothSetConnectionParamsRequest', [
    [1, 'address', 'uint64'], [2, 'minInterval', 'uint32'], [3, 'maxInterval', 'uint32'], [4, 'latency', 'uint32'], [5, 'timeout', 'uint32'],
  ]],
  [146, 'BluetoothSetConnectionParamsResponse', [[1, 'address', 'uint64'], [2, 'error', 'int32']]],
];

var BY_ID = {};
var BY_NAME = {};
for (var i = 0; i < LIST.length; i++) {
  var message = { id: LIST[i][0], name: LIST[i][1], fields: LIST[i][2] };
  BY_ID[message.id] = message;
  BY_NAME[message.name] = message;
}

/** ListEntities…Response by the kind of entity it lists, and the state message of each kind. */
var ENTITY_KINDS = {
  ListEntitiesBinarySensorResponse: 'binary_sensor',
  ListEntitiesCoverResponse: 'cover',
  ListEntitiesFanResponse: 'fan',
  ListEntitiesLightResponse: 'light',
  ListEntitiesSensorResponse: 'sensor',
  ListEntitiesSwitchResponse: 'switch',
  ListEntitiesTextSensorResponse: 'text_sensor',
  ListEntitiesCameraResponse: 'camera',
  ListEntitiesClimateResponse: 'climate',
  ListEntitiesWaterHeaterResponse: 'water_heater',
  ListEntitiesNumberResponse: 'number',
  ListEntitiesSelectResponse: 'select',
  ListEntitiesSirenResponse: 'siren',
  ListEntitiesLockResponse: 'lock',
  ListEntitiesButtonResponse: 'button',
  ListEntitiesMediaPlayerResponse: 'media_player',
  ListEntitiesAlarmControlPanelResponse: 'alarm_control_panel',
  ListEntitiesTextResponse: 'text',
  ListEntitiesDateResponse: 'date',
  ListEntitiesTimeResponse: 'time',
  ListEntitiesDateTimeResponse: 'datetime',
  ListEntitiesEventResponse: 'event',
  ListEntitiesValveResponse: 'valve',
  ListEntitiesUpdateResponse: 'update',
};

var STATE_KINDS = {
  BinarySensorStateResponse: 'binary_sensor',
  CoverStateResponse: 'cover',
  FanStateResponse: 'fan',
  LightStateResponse: 'light',
  SensorStateResponse: 'sensor',
  SwitchStateResponse: 'switch',
  TextSensorStateResponse: 'text_sensor',
  ClimateStateResponse: 'climate',
  WaterHeaterStateResponse: 'water_heater',
  NumberStateResponse: 'number',
  SelectStateResponse: 'select',
  SirenStateResponse: 'siren',
  LockStateResponse: 'lock',
  MediaPlayerStateResponse: 'media_player',
  AlarmControlPanelStateResponse: 'alarm_control_panel',
  TextStateResponse: 'text',
  DateStateResponse: 'date',
  TimeStateResponse: 'time',
  DateTimeStateResponse: 'datetime',
  EventResponse: 'event',
  ValveStateResponse: 'valve',
  UpdateStateResponse: 'update',
};

module.exports = {
  TYPES: TYPES,
  BY_ID: BY_ID,
  BY_NAME: BY_NAME,
  ENTITY_KINDS: ENTITY_KINDS,
  STATE_KINDS: STATE_KINDS,
};
