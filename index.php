<?php
/**
 * TempFan - Auto Fan Control Entry Point for Apache/XAMPP
 *
 * Serves html/index.html from the project root. That file references its
 * assets as ../css and ../js (relative to html/), so those paths are
 * rewritten to be relative to the root here.
 */
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');
header('Cache-Control: no-cache');

$html = file_get_contents(__DIR__ . '/html/index.html');
echo str_replace(['"../css/', '"../js/'], ['"css/', '"js/'], $html);
