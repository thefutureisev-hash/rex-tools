<?php
declare(strict_types=1);

/*
 * Sign in from the REX hub (hub.rexperts.co.uk). The hub sends the browser here with a pass:
 *
 *   base64url(JSON claims) "." base64url(HMAC-SHA256(SSO_SECRET, first part))
 *
 * Passes last 60 seconds and work once. The secret lives in app/config/sso.php, which only
 * returns it: <?php return '...at least 32 characters...';
 * This page then starts the same session the sign-in form does, as the admin or as a team member.
 */

require __DIR__ . '/_boot.php';

session_name('outreach_admin');
session_set_cookie_params([
    'lifetime' => 0,
    'path'     => '/',
    'secure'   => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
    'httponly' => true,
    'samesite' => 'Strict',
]);
session_start();
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');

function sso_fail(string $why): never
{
    http_response_code(403);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Sign in</title><style>body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#f6f7f8;color:#1f2937}'
        . 'div{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:24px;max-width:420px}a{color:#0f5132}</style></head><body><div>'
        . '<h2>Couldn\'t sign you in</h2><p>' . htmlspecialchars($why, ENT_QUOTES) . '</p>'
        . '<p><a href="index.php?p=login">Sign in with your Outreach password</a></p></div></body></html>';
    exit;
}

function sso_b64(string $s): string|false
{
    return base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
}

$secretFile = APP_ROOT . '/config/sso.php';
$secret = is_file($secretFile) ? (string) (require $secretFile) : '';
if (strlen($secret) < 32) {
    sso_fail('Single sign-in is not set up on this site.');
}

$parts = explode('.', (string) ($_GET['t'] ?? ''));
if (count($parts) !== 2) {
    sso_fail('That sign-in link is not valid.');
}
[$body, $sig] = $parts;
$want = rtrim(strtr(base64_encode(hash_hmac('sha256', $body, $secret, true)), '+/', '-_'), '=');
if (!hash_equals($want, $sig)) {
    sso_fail('That sign-in link is not valid.');
}
$json = sso_b64($body);
$c = $json === false ? null : json_decode($json, true);
if (!is_array($c)) {
    sso_fail('That sign-in link is not valid.');
}
$now = time();
if (($c['app'] ?? '') !== 'outreach') {
    sso_fail('That sign-in link is for a different app.');
}
if (!is_int($c['exp'] ?? null) || $c['exp'] < $now || (int) ($c['iat'] ?? 0) > $now + 30) {
    sso_fail('That sign-in link has expired. Open Outreach again from the hub.');
}
$nonce = (string) ($c['nonce'] ?? '');
if (!preg_match('/^[a-f0-9]{32}$/', $nonce)) {
    sso_fail('That sign-in link is not valid.');
}

// Each pass works once: remember the ones used until they expire
$fh = fopen(APP_ROOT . '/storage/sso-nonces.json', 'c+');
if (!$fh || !flock($fh, LOCK_EX)) {
    sso_fail('Could not sign you in just now. Try again from the hub.');
}
$used = json_decode((string) stream_get_contents($fh), true);
$used = array_filter(is_array($used) ? $used : [], fn($exp) => is_int($exp) && $exp >= $now);
if (isset($used[$nonce])) {
    flock($fh, LOCK_UN);
    sso_fail('That sign-in link has already been used. Open Outreach again from the hub.');
}
$used[$nonce] = $c['exp'];
ftruncate($fh, 0);
rewind($fh);
fwrite($fh, (string) json_encode($used));
fflush($fh);
flock($fh, LOCK_UN);
fclose($fh);

$who = $c['outreach'] ?? null;
$email = (string) ($c['email'] ?? '');
if (is_array($who) && ($who['kind'] ?? '') === 'admin') {
    session_regenerate_id(true);
    unset($_SESSION['team']);
    $_SESSION['admin'] = true;
    $_SESSION['csrf'] = random_token();
    if (function_exists('log_event')) {
        log_event(null, 'login', 'Admin signed in from the hub (' . $email . ')');
    }
    header('Location: index.php?p=dashboard');
    exit;
}
if (is_array($who) && ($who['kind'] ?? '') === 'team') {
    $member = Db::one('SELECT * FROM team_users WHERE username = ? AND active = 1', [strtolower(trim((string) ($who['username'] ?? '')))]);
    if (!$member) {
        sso_fail('There is no active Outreach team member with the username the hub gave. Ask an admin to check it on the hub\'s Team page.');
    }
    Db::exec('UPDATE team_users SET last_login_at = ? WHERE id = ?', [db_time(now()), (int) $member['id']]);
    session_regenerate_id(true);
    unset($_SESSION['admin']);
    $_SESSION['team'] = (int) $member['id'];
    $_SESSION['csrf'] = random_token();
    header('Location: index.php?p=team');
    exit;
}
sso_fail('That sign-in link is not valid.');
