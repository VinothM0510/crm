<?php
/*
 * Ready enquiry form for any PHP website. It shows the form and sends it to the CRM with a POST request.
 * This PHP code runs on the web server, so visitors can never see the API key.
 *
 * SET THESE TWO VALUES:
 */
$API_KEY = getenv('CRM_API_KEY') ?: 'PASTE_YOUR_API_KEY_HERE';   // CRM > Settings > Website forms & API keys
$CRM_URL = getenv('CRM_URL') ?: 'http://127.0.0.1:4000';          // live website: https://your-crm-address

$HEARD = ['Facebook', 'Instagram', 'YouTube', 'WhatsApp', 'Google search', 'LinkedIn', 'Twitter / X', 'Friend / Relative', 'Newspaper / Hoarding', 'Other'];

/** Call the CRM. Returns [status code, decoded answer]. */
function crm($method, $url, $key, $body = null, $extra = []) {
  $ch = curl_init($url);
  curl_setopt_array($ch, [
    CURLOPT_CUSTOMREQUEST  => $method,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT        => 10,
    CURLOPT_HTTPHEADER     => array_merge(['Content-Type: application/json', 'X-API-Key: ' . $key], $extra),
  ]);
  if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
  $answer = curl_exec($ch);
  $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  return [$status, json_decode((string) $answer, true)];
}
function h($v) { return htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8'); }
function old($k) { return h($_POST[$k] ?? ''); }

// project list comes from the CRM, so a new project appears here by itself
[$s, $j] = crm('GET', "$CRM_URL/api/v1/public/products", $API_KEY);
$projects = $s === 200 ? ($j['data'] ?? []) : [];

$error = '';
$done = false;

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  $v = [];
  foreach (['name', 'email', 'phone', 'productId', 'heardFrom', 'message', '_hp', 'sid'] as $k) $v[$k] = trim((string) ($_POST[$k] ?? ''));

  if ($v['name'] === '') $error = 'Please enter your name.';
  elseif (!filter_var($v['email'], FILTER_VALIDATE_EMAIL)) $error = 'Please enter a valid email address.';
  elseif (strlen(preg_replace('/\D/', '', $v['phone'])) < 7) $error = 'Please enter your phone number.';
  elseif ($v['productId'] === '') $error = 'Please select the project.';
  elseif ($v['heardFrom'] === '') $error = 'Please tell us how you know about us.';
  elseif ($v['message'] === '') $error = 'Please write your message.';
  elseif (empty($_POST['consent'])) $error = 'Please tick the privacy consent box.';
  else {
    // ---------- the POST request to the CRM ----------
    [$status, $answer] = crm('POST', "$CRM_URL/api/v1/public/enquiries", $API_KEY, [
      'formKey'     => 'contact-us',
      'name'        => $v['name'],
      'email'       => $v['email'],
      'phone'       => $v['phone'],
      'countryCode' => 'IN',
      'productId'   => $v['productId'],
      'heardFrom'   => $v['heardFrom'],
      'message'     => $v['message'],
      '_hp'         => $v['_hp'],
      'consent'     => ['given' => true, 'policyVersion' => 'v1'],
      'pageUrl'     => substr((empty($_SERVER['HTTPS']) ? 'http://' : 'https://') . ($_SERVER['HTTP_HOST'] ?? '') . ($_SERVER['REQUEST_URI'] ?? ''), 0, 500),
      'clientIp'    => $_SERVER['REMOTE_ADDR'] ?? '',
    ], ['Idempotency-Key: ' . substr($v['sid'], 0, 100)]);

    if ($status === 200 || $status === 202) $done = true;
    elseif ($status === 429) $error = 'Too many enquiries. Please try again later.';
    else {
      error_log('CRM enquiry failed: ' . $status . ' ' . json_encode($answer));
      $error = 'Sorry, your enquiry could not be sent. Please try again.';
    }
  }
}
$sid = $_POST['sid'] ?? bin2hex(random_bytes(12)); // stops a double click creating two enquiries
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Contact us</title>
<style>
  *{box-sizing:border-box} body{margin:0;font-family:system-ui,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a}
  .box{max-width:520px;margin:40px auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:26px}
  label{display:block;font-size:13px;font-weight:600;margin:10px 0 4px}
  input,select,textarea{width:100%;padding:11px 12px;border:1px solid #cbd5e1;border-radius:8px;font:inherit}
  .check{display:flex;gap:8px;font-weight:400;margin-top:12px} .check input{width:auto}
  button{margin-top:16px;width:100%;padding:13px;border:0;border-radius:9px;background:#4f46e5;color:#fff;font-size:16px;font-weight:700;cursor:pointer}
  .err{color:#b91c1c;margin-top:10px} .ok{text-align:center;color:#065f46}
  .hp{position:absolute;left:-9999px}
</style>
</head>
<body>
<div class="box">
<?php if ($done): ?>
  <div class="ok"><h2>Thank you!</h2><p>We received your enquiry. Our team will contact you shortly.</p></div>
<?php else: ?>
  <h2>Contact us</h2>
  <form method="post">
    <input type="hidden" name="sid" value="<?= h($sid) ?>">
    <label for="name">Full name *</label><input id="name" name="name" value="<?= old('name') ?>">
    <label for="email">Email *</label><input id="email" name="email" type="email" value="<?= old('email') ?>">
    <label for="phone">Phone number *</label><input id="phone" name="phone" type="tel" value="<?= old('phone') ?>">
    <label for="productId">Project *</label>
    <select id="productId" name="productId">
      <option value="">Select project…</option>
      <?php foreach ($projects as $p): ?>
        <option value="<?= h($p['productId']) ?>" <?= ($_POST['productId'] ?? '') === $p['productId'] ? 'selected' : '' ?>><?= h($p['name']) ?></option>
      <?php endforeach; ?>
    </select>
    <label for="heardFrom">How do you know about us? *</label>
    <select id="heardFrom" name="heardFrom">
      <option value="">Select…</option>
      <?php foreach ($HEARD as $x): ?>
        <option <?= ($_POST['heardFrom'] ?? '') === $x ? 'selected' : '' ?>><?= h($x) ?></option>
      <?php endforeach; ?>
    </select>
    <label for="message">Message *</label><textarea id="message" name="message" rows="4"><?= old('message') ?></textarea>
    <div class="hp" aria-hidden="true"><input name="_hp" tabindex="-1" autocomplete="off"></div>
    <label class="check"><input type="checkbox" name="consent" value="1"> I agree to the privacy policy and to be contacted about my enquiry.</label>
    <?php if ($error): ?><div class="err"><?= h($error) ?></div><?php endif; ?>
    <button type="submit">Send enquiry</button>
  </form>
<?php endif; ?>
</div>
</body>
</html>
