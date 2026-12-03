<?php
/**
 * php/history.php - Endpoint for History logs and the Archive
 * History and Archive are both read from the `readings` table; a log is archived when `archived_at` is set.
 */

require_once __DIR__ . '/database.php';

header('Content-Type: application/json; charset=utf-8');

$pdo = getDBConnection();
if (!$pdo) {
    echo json_encode(['success' => false, 'source' => 'memory', 'message' => 'MySQL database offline or unavailable']);
    exit;
}

const LOG_COLUMNS = 'id, temperature, humidity, fan_speed, fan_status, mode, created_at, archived_at';

function formatLog(array $r): array {
    return [
        'id' => (int)$r['id'],
        'timestamp' => $r['created_at'],
        'temperature' => (float)$r['temperature'],
        'humidity' => $r['humidity'] !== null ? (float)$r['humidity'] : null,
        'fanSpeed' => (int)$r['fan_speed'],
        'fanStatus' => $r['fan_status'],
        'controlMode' => $r['mode'],
        'archivedAt' => $r['archived_at']
    ];
}

try {
    // Added on demand so existing installations work without re-running setup.
    $pdo->exec('ALTER TABLE readings ADD COLUMN IF NOT EXISTS archived_at DATETIME NULL');
    $pdo->exec('ALTER TABLE readings ADD COLUMN IF NOT EXISTS restored_at DATETIME NULL');

    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        // Automatic archiving: a log leaves History once it is one week (7 days) old.
        // A restored log counts from the day it was restored, so it is not archived again straight away.
        $pdo->exec("UPDATE readings SET archived_at = NOW()
                    WHERE archived_at IS NULL
                      AND created_at <= NOW() - INTERVAL 7 DAY
                      AND (restored_at IS NULL OR restored_at <= NOW() - INTERVAL 7 DAY)");

        $counts = $pdo->query("SELECT SUM(archived_at IS NULL) AS active_count, SUM(archived_at IS NOT NULL) AS archive_count FROM readings")->fetch();
        $activeCount = (int)$counts['active_count'];
        $archiveCount = (int)$counts['archive_count'];

        // The page already holds everything up to `since`: send only the newer logs when nothing else changed
        if (isset($_GET['since'])) {
            $stmt = $pdo->prepare("SELECT " . LOG_COLUMNS . " FROM readings WHERE archived_at IS NULL AND id > ? ORDER BY created_at DESC, id DESC");
            $stmt->execute([(int)$_GET['since']]);
            $newLogs = $stmt->fetchAll();
            $knownActive = (int)($_GET['active'] ?? -1);
            $knownArchived = (int)($_GET['archived'] ?? -1);

            if ($knownActive + count($newLogs) === $activeCount && $knownArchived === $archiveCount) {
                echo json_encode([
                    'success' => true,
                    'full' => false,
                    'logs' => array_map('formatLog', $newLogs)
                ]);
                exit;
            }
        }

        $logs = $pdo->query("SELECT " . LOG_COLUMNS . " FROM readings WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC")->fetchAll();
        $archive = $pdo->query("SELECT " . LOG_COLUMNS . " FROM readings WHERE archived_at IS NOT NULL ORDER BY created_at DESC, id DESC")->fetchAll();

        echo json_encode([
            'success' => true,
            'full' => true,
            'logs' => array_map('formatLog', $logs),
            'archive' => array_map('formatLog', $archive)
        ]);
        exit;
    }

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $input = json_decode(file_get_contents('php://input'), true);
        if (!is_array($input)) $input = [];

        $action = $input['action'] ?? '';
        if (!in_array($action, ['archive', 'restore', 'delete'], true)) {
            http_response_code(400);
            echo json_encode(['success' => false, 'error' => 'Unknown archive action.']);
            exit;
        }

        // Manual archiving moves active History logs; restore and delete only ever touch archived logs
        $where = $action === 'archive' ? 'archived_at IS NULL' : 'archived_at IS NOT NULL';
        $params = [];
        // 'all' is accepted for restore and delete only, so History can never be archived wholesale by mistake
        if (($input['ids'] ?? null) !== 'all' || $action === 'archive') {
            $ids = is_array($input['ids'] ?? null) ? array_values(array_unique(array_map('intval', $input['ids']))) : [];
            if (count($ids) === 0 || count($ids) > 1000) {
                http_response_code(422);
                echo json_encode(['success' => false, 'error' => 'Select between 1 and 1000 logs.']);
                exit;
            }
            $where .= ' AND id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')';
            $params = $ids;
        }

        if ($action === 'archive') {
            $sql = "UPDATE readings SET archived_at = NOW() WHERE $where";
        } elseif ($action === 'restore') {
            $sql = "UPDATE readings SET archived_at = NULL, restored_at = NOW() WHERE $where";
        } else {
            $sql = "DELETE FROM readings WHERE $where";
        }
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);

        echo json_encode(['success' => true, 'action' => $action, 'count' => $stmt->rowCount()]);
        exit;
    }

    http_response_code(405);
    echo json_encode(['success' => false, 'error' => 'Method not allowed']);
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['success' => false, 'error' => $e->getMessage()]);
}
