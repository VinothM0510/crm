# Website Enquiry API

Send the contact form of any web page into the CRM. Each enquiry becomes a lead under the chosen project.

## Basics

| | |
|---|---|
| Base URL (on this computer) | `http://127.0.0.1:4000/api/v1/public` |
| Base URL (live website) | `https://YOUR-CRM-API-ADDRESS/api/v1/public` |
| Authentication | Header `X-API-Key: YOUR_API_KEY` |
| Format | JSON (`Content-Type: application/json`) |

**API key:** in the CRM open **Settings → Website forms & API keys**, create a key for your website and copy it. It is shown only once.

**Keep the key on your web server.** Never put it in the HTML or JavaScript that visitors download. The page sends the form to your own server, and your server calls this API.

**Local use:** the CRM accepts connections from the same computer only. A website hosted elsewhere can reach it only after the CRM is put on a server with HTTPS.

## 1. List the projects

`GET /products`

```json
{ "data": [ { "productId": "PR001", "name": "Project 1" },
            { "productId": "PR002", "name": "Project2" },
            { "productId": "PR003", "name": "Project3" } ] }
```

## 2. Send an enquiry

`POST /enquiries`

Optional header: `Idempotency-Key: <unique id for this submission>` so that a double click does not create two enquiries.

### Fields

| Field | Required | Notes |
|---|---|---|
| `formKey` | Yes | Use `contact-us` |
| `name` | Yes | Full name |
| `email` | Email or phone | |
| `phone` | Email or phone | |
| `countryCode` | No | `IN` |
| `productId` | No (recommended) | The project, for example `PR003` |
| `message` | No | Up to 5000 characters |
| `heardFrom` | No | How the visitor knows you, for example `Instagram` |
| `consent` | No (recommended) | `{ "given": true, "policyVersion": "v1" }` |
| `pageUrl` | No | Address of the page with the form |
| `utm_source`, `utm_medium`, `utm_campaign` | No | Advertising tracking |
| `clientIp` | No (recommended) | The visitor's IP address, so limits apply per visitor |
| `_hp` | No | Hidden "trap" field. Send it empty. If a bot fills it, the enquiry is marked as spam |

The CRM requires only the fields marked "Yes" or "Email or phone". Your own page can require more.

### Example request

```bash
curl -X POST http://127.0.0.1:4000/api/v1/public/enquiries \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_API_KEY" \
  -d '{"formKey":"contact-us","name":"Asha Kumar","email":"asha@example.com","phone":"9876543210","countryCode":"IN","productId":"PR003","message":"I want details","heardFrom":"Instagram","consent":{"given":true,"policyVersion":"v1"}}'
```

### Answers

| Status | Meaning |
|---|---|
| `202` | Received: `{ "data": { "id": "...", "status": "received" } }` |
| `200` | Same submission sent again (`"duplicate": true`), nothing new saved |
| `400` | A field is missing or wrong. See `error.message` and `error.details` |
| `401` | API key missing, wrong or revoked |
| `403` | This website address is not allowed for the key |
| `429` | Too many submissions. Limits: 30 per minute per visitor, 5 per hour per email |

## Server code: Node.js

```js
// your own server: receives the form, then calls the CRM
const response = await fetch('http://127.0.0.1:4000/api/v1/public/enquiries', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.CRM_API_KEY },
  body: JSON.stringify({ ...formFields, formKey: 'contact-us', clientIp: visitorIp }),
});
const result = await response.json();
```

A complete working example is in `demo-website/server.js` and `demo-website/index.html`.

## Server code: PHP

```php
<?php
$data = [
  'formKey'   => 'contact-us',
  'name'      => $_POST['name']    ?? '',
  'email'     => $_POST['email']   ?? '',
  'phone'     => $_POST['phone']   ?? '',
  'message'   => $_POST['message'] ?? '',
  'productId' => 'PR003',
  'clientIp'  => $_SERVER['REMOTE_ADDR'],
];
$ch = curl_init('http://127.0.0.1:4000/api/v1/public/enquiries');
curl_setopt_array($ch, [
  CURLOPT_POST           => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'X-API-Key: ' . getenv('CRM_API_KEY')],
  CURLOPT_POSTFIELDS     => json_encode($data),
]);
$answer = curl_exec($ch);
$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);
http_response_code($status);
echo $answer;
```
