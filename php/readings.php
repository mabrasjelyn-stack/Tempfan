<?php
/**
 * php/readings.php - Endpoint for telemetry readings
 */

require_once __DIR__ . '/database.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    exit(0);
}

$pdo = getDBConnection();
if (!$pdo) {
    echo json_encode(['success' => false, 'source' => 'memory', 'message' => 'MySQL database offline or unavailable']);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    try {
        $stmt = $pdo->query("SELECT id, temperature, humidity, fan_speed, fan_status, mode, created_at FROM readings ORDER BY id DESC LIMIT 12");
        $rows = $stmt->fetchAll();
        $reversed = array_reverse($rows);

        $readings = array_map(function($r) {
            $time = date('g:i A', strtotime($r['created_at']));
            return [
                'id' => (int)$r['id'],
                'temp' => (float)$r['temperature'],
                'humidity' => $r['humidity'] !== null ? (float)$r['humidity'] : null,
                'speed' => (int)$r['fan_speed'],
                'status' => $r['fan_status'],
                'timeLabel' => $time,
                'timestamp' => $r['created_at']
            ];
        }, $reversed);

        $latest = end($readings) ?: null;

        echo json_encode([
            'success' => true,
            'source' => 'mysql',
            'latest' => $latest,
            'readings' => $readings
        ]);
    } catch (Exception $e) {
        echo json_encode(['success' => false, 'error' => $e->getMessage()]);
    }
    exit;
}

// Control settings from the web (Settings page) handed to the ESP32 so the real fan follows them
function deviceConfig(PDO $pdo): ?array {
    $settings = $pdo->query("SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('control_mode', 'manual_fan_speed')")->fetchAll(PDO::FETCH_KEY_PAIR);
    $levels = [];
    foreach ($pdo->query("SELECT level_key, min_temp, max_temp, fan_speed FROM thresholds")->fetchAll() as $row) {
        $levels[$row['level_key']] = $row;
    }
    if (!isset($levels['low'], $levels['medium'], $levels['high'])) return null;
    return [
        'controlMode' => $settings['control_mode'] ?? 'Automatic',
        'manualFanSpeed' => isset($settings['manual_fan_speed']) ? (int)$settings['manual_fan_speed'] : 70,
        'lowMax' => (float)$levels['low']['max_temp'],
        'lowSpeed' => (int)$levels['low']['fan_speed'],
        'medSpeed' => (int)$levels['medium']['fan_speed'],
        'highMin' => (float)$levels['high']['min_temp'],
        'highSpeed' => (int)$levels['high']['fan_speed']
    ];
}

// Marks the ESP32 as online and records whether its sensor is working (and its fan speed while it is not)
function markDeviceOnline(PDO $pdo, bool $sensorOk, int $fanSpeed): void {
    $upsert = $pdo->prepare("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = NOW()");
    $upsert->execute(['system_status', 'online']);
    $upsert->execute(['sensor_status', $sensorOk ? 'ok' : 'error']);
    $upsert->execute(['device_fan_speed', (string)$fanSpeed]);
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $input = json_decode(file_get_contents('php://input'), true);
    if (!$input) $input = $_POST;

    // Heartbeat: the ESP32 is online but the DHT11 gave no reading. Nothing is logged; it still gets the
    // control settings so Manual mode keeps working without the sensor.
    if (($input['source'] ?? '') === 'ESP32' && !empty($input['sensorError'])) {
        try {
            $speed = max(0, min(100, (int)($input['fanSpeed'] ?? 0)));
            markDeviceOnline($pdo, false, $speed);
            $response = ['success' => true, 'heartbeat' => true];
            $config = deviceConfig($pdo);
            if ($config) $response['config'] = $config;
            echo json_encode($response);
        } catch (Exception $e) {
            http_response_code(500);
            echo json_encode(['success' => false, 'error' => $e->getMessage()]);
        }
        exit;
    }

    $temp = isset($input['temperature']) ? (float)$input['temperature'] : null;
    $humidity = isset($input['humidity']) && $input['humidity'] !== '' ? (float)$input['humidity'] : null;
    $speed = isset($input['fanSpeed']) ? (int)$input['fanSpeed'] : 0;
    // The fan status always follows the speed: 0% is OFF, anything above is ON
    $status = $speed > 0 ? 'ON' : 'OFF';
    $mode = isset($input['controlMode']) ? $input['controlMode'] : 'Automatic';

    if ($temp === null) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Temperature is required']);
        exit;
    }
    if ($temp < -40 || $temp > 125 || ($humidity !== null && ($humidity < 0 || $humidity > 100)) || $speed < 0 || $speed > 100) {
        http_response_code(422);
        echo json_encode(['success' => false, 'error' => 'Telemetry values are outside the supported range.']);
        exit;
    }

    try {
        $stmt = $pdo->prepare("INSERT INTO readings (temperature, humidity, fan_speed, fan_status, mode, created_at) VALUES (?, ?, ?, ?, ?, NOW())");
        $stmt->execute([$temp, $humidity, $speed, $status, $mode]);
        $newId = $pdo->lastInsertId();
        $response = [
            'success' => true,
            'id' => $newId,
            'temperature' => $temp,
            'humidity' => $humidity,
            'fanSpeed' => $speed,
            'fanStatus' => $status,
            'controlMode' => $mode
        ];

        if (($input['source'] ?? '') === 'ESP32') {
            markDeviceOnline($pdo, true, $speed);
            $config = deviceConfig($pdo);
            if ($config) $response['config'] = $config;
        }

        echo json_encode($response);
    } catch (Exception $e) {
        http_response_code(500);
        echo json_encode(['success' => false, 'error' => $e->getMessage()]);
    }
    exit;
}
