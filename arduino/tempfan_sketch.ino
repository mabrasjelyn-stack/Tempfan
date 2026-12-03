/*
 * TempFan — ESP32 + DHT11 Wi-Fi Fan Controller
 *
 * Hardware from the final project specification:
 *   DHT11 data -> GPIO 4, 2N2222 fan PWM base (through 1 kΩ) -> GPIO 18
 *   DC fan is protected by a 1N4007 flyback diode and powered from 5 V.
 *
 * Install the "DHT sensor library" (Adafruit) before uploading. Enter the
 * local Wi-Fi credentials and the LAN address of the computer running XAMPP.
 *
 * Every telemetry post is answered with the dashboard's control settings
 * (Automatic / Manual mode, manual speed, and the temperature thresholds),
 * so changes made on the web Settings page reach the real fan.
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <DHT.h>

constexpr uint8_t DHT_PIN = 4;
constexpr uint8_t DHT_TYPE = DHT11;
constexpr uint8_t FAN_PWM_PIN = 18;
constexpr uint8_t PWM_CHANNEL = 0;
// 1 kHz suits a small DC fan switched by a 2N2222 (25 kHz is meant for 4-wire PC fans and can leave it stalled)
constexpr uint16_t PWM_FREQUENCY = 1000;
constexpr uint8_t PWM_RESOLUTION = 8;
// A stopped fan gets full power for a moment so it can start turning at lower speeds
constexpr unsigned long FAN_KICKSTART_MS = 400;
// Lowest power (in %) at which the fan still keeps turning. Any speed from 1% to 100% is spread over
// this range, so 1% is the slowest the fan can turn, 100% is full speed, and only 0% stops it.
// If the fan still stops at 1%, raise this number; if 1% is too fast, lower it.
constexpr int FAN_MIN_POWER_PERCENT = 40;

const char* WIFI_SSID = "TV";
const char* WIFI_PASSWORD = "123459876";
// Replace the IP address with the XAMPP host's LAN address; do not use localhost.
const char* TELEMETRY_URL = "http://192.168.1.25/TempFan/php/readings.php";

DHT dht(DHT_PIN, DHT_TYPE);

float lowThresholdMax = 30.0;
float highThresholdMin = 36.0;
int speedLowPercent = 30;
int speedMedPercent = 60;
int speedHighPercent = 100;

String controlMode = "Automatic";
int manualFanSpeed = 70;
int currentFanSpeed = 0;
float currentTemp = NAN;
float currentHumidity = NAN;
unsigned long lastTelemetryTime = 0;
constexpr unsigned long TELEMETRY_INTERVAL = 3000;

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to Wi-Fi");
  const unsigned long started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 15000) {
    delay(500);
    Serial.print('.');
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " connected" : " unavailable");
}

// Low Speed: <= 30°C -> 30% | Medium Speed: 31°C - 35°C -> 60% | High Speed: >= 36°C -> 100%
// Anything between Low and High (e.g. 30.5°C or 35.5°C) runs at Medium, the same as the dashboard.
int automaticSpeed(float temperature) {
  if (temperature <= lowThresholdMax) return speedLowPercent;
  if (temperature < highThresholdMin) return speedMedPercent;
  return speedHighPercent;
}

void writeFanDuty(uint32_t duty) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(FAN_PWM_PIN, duty);   // ESP32 core 3.x writes by pin
#else
  ledcWrite(PWM_CHANNEL, duty);   // ESP32 core 2.x writes by channel
#endif
}

// 0% -> off. 1%..100% -> FAN_MIN_POWER_PERCENT..100% power, so every setting above 0 keeps the fan turning
uint32_t fanDuty(int percent) {
  if (percent <= 0) return 0;
  const long minDuty = map(FAN_MIN_POWER_PERCENT, 0, 100, 0, 255);
  return map(percent, 1, 100, minDuty, 255);
}

void setFanSpeed(int percent) {
  const int previousSpeed = currentFanSpeed;
  currentFanSpeed = constrain(percent, 0, 100);
  // Kick-start: a DC fan often cannot start from standstill at 30-60% power
  if (previousSpeed == 0 && currentFanSpeed > 0 && currentFanSpeed < 100) {
    writeFanDuty(255);
    delay(FAN_KICKSTART_MS);
  }
  writeFanDuty(fanDuty(currentFanSpeed));
}

// Reads a value such as "lowMax":30.5 or "controlMode":"Manual" from the server's JSON reply
bool jsonValue(const String& json, const char* key, String& out) {
  const String token = String("\"") + key + "\":";
  int start = json.indexOf(token);
  if (start < 0) return false;
  start += token.length();
  if (json[start] == '"') {
    const int end = json.indexOf('"', start + 1);
    if (end < 0) return false;
    out = json.substring(start + 1, end);
  } else {
    int end = start;
    while (end < (int)json.length() && json[end] != ',' && json[end] != '}') end++;
    out = json.substring(start, end);
    out.trim();
  }
  return out.length() > 0 && out != "null";
}

// Applies the control settings from the web dashboard (sent back after each telemetry post)
void applyServerConfig(const String& response) {
  const int configStart = response.indexOf("\"config\":");
  if (configStart < 0) return;
  const String config = response.substring(configStart);

  String value;
  if (jsonValue(config, "controlMode", value) && (value == "Automatic" || value == "Manual")) controlMode = value;
  if (jsonValue(config, "manualFanSpeed", value)) manualFanSpeed = constrain(value.toInt(), 0, 100);
  if (jsonValue(config, "lowMax", value)) lowThresholdMax = value.toFloat();
  if (jsonValue(config, "lowSpeed", value)) speedLowPercent = constrain(value.toInt(), 0, 100);
  if (jsonValue(config, "medSpeed", value)) speedMedPercent = constrain(value.toInt(), 0, 100);
  if (jsonValue(config, "highMin", value)) highThresholdMin = value.toFloat();
  if (jsonValue(config, "highSpeed", value)) speedHighPercent = constrain(value.toInt(), 0, 100);
}

// Posts to the dashboard and applies the control settings it sends back. Returns true on success.
bool postToServer(const String& payload) {
  if (WiFi.status() != WL_CONNECTED) return false;

  HTTPClient http;
  http.begin(TELEMETRY_URL);
  http.addHeader("Content-Type", "application/json");
  const int responseCode = http.POST(payload);
  Serial.printf("Telemetry HTTP %d: %s\n", responseCode, payload.c_str());
  const bool ok = responseCode == HTTP_CODE_OK;
  if (ok) applyServerConfig(http.getString());
  http.end();
  return ok;
}

void sendTelemetry() {
  const String fanStatus = currentFanSpeed > 0 ? "ON" : "OFF";
  const String payload = "{\"temperature\":" + String(currentTemp, 1) +
    ",\"humidity\":" + String(currentHumidity, 1) +
    ",\"fanSpeed\":" + String(currentFanSpeed) +
    ",\"fanStatus\":\"" + fanStatus + "\"" +
    ",\"controlMode\":\"" + controlMode + "\"" +
    ",\"source\":\"ESP32\"}";

  if (postToServer(payload)) {
    // Use the latest settings straight away instead of waiting for the next reading
    setFanSpeed(controlMode == "Automatic" ? automaticSpeed(currentTemp) : manualFanSpeed);
  }
}

// No sensor reading: tell the dashboard the ESP32 is still online and pick up the latest settings,
// so Manual mode keeps working even without the DHT11.
void sendHeartbeat() {
  const String payload = "{\"sensorError\":true" +
    String(",\"fanSpeed\":") + String(currentFanSpeed) +
    ",\"controlMode\":\"" + controlMode + "\"" +
    ",\"source\":\"ESP32\"}";

  if (postToServer(payload) && controlMode == "Manual") setFanSpeed(manualFanSpeed);
}

void handleSerialCommands() {
  if (!Serial.available()) return;
  const String command = Serial.readStringUntil('\n');
  if (command == "SET_MODE:AUTO") controlMode = "Automatic";
  else if (command == "SET_MODE:MANUAL") controlMode = "Manual";
  else if (command.startsWith("SET_SPEED:")) {
    manualFanSpeed = constrain(command.substring(10).toInt(), 0, 100);
    controlMode = "Manual";
  }
}

void setup() {
  Serial.begin(115200);
  dht.begin();
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  // ESP32 core 3.x replaced ledcSetup + ledcAttachPin with a single ledcAttach
  ledcAttach(FAN_PWM_PIN, PWM_FREQUENCY, PWM_RESOLUTION);
#else
  ledcSetup(PWM_CHANNEL, PWM_FREQUENCY, PWM_RESOLUTION);
  ledcAttachPin(FAN_PWM_PIN, PWM_CHANNEL);
#endif
  setFanSpeed(0);
  connectWiFi();
}

void loop() {
  connectWiFi();
  handleSerialCommands();

  const float temperature = dht.readTemperature();
  const float humidity = dht.readHumidity();
  if (!isnan(temperature) && !isnan(humidity)) {
    currentTemp = temperature;
    currentHumidity = humidity;
    setFanSpeed(controlMode == "Automatic" ? automaticSpeed(currentTemp) : manualFanSpeed);

    if (millis() - lastTelemetryTime >= TELEMETRY_INTERVAL) {
      sendTelemetry();
      lastTelemetryTime = millis();
    }
  } else {
    Serial.println("DHT11 read failed; check the sensor wiring.");
    // Manual mode does not need the sensor; Automatic keeps the last speed until readings return
    if (controlMode == "Manual") setFanSpeed(manualFanSpeed);

    if (millis() - lastTelemetryTime >= TELEMETRY_INTERVAL) {
      sendHeartbeat();
      lastTelemetryTime = millis();
    }
  }
  delay(2000); // DHT11 must not be polled faster than about once every 2 seconds.
}
