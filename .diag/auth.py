import hashlib, hmac, json, time, urllib.parse, urllib.request, os
tok = os.environ["T"].encode()
params = {
    "auth_date": str(int(time.time())),
    "query_id": "AAHdiagTEST",
    "user": json.dumps({"id": 123456789, "first_name": "Diag", "username": "diag_probe"}, separators=(",", ":")),
}
dcs = "\n".join(k + "=" + params[k] for k in sorted(params))
secret = hmac.new(b"WebAppData", tok, hashlib.sha256).digest()
h = hmac.new(secret, dcs.encode(), hashlib.sha256).hexdigest()
init = urllib.parse.urlencode(params) + "&hash=" + h
req = urllib.request.Request("https://zhelezny-api.zhelezny-dnevnik.workers.dev/api/me", headers={
    "X-Init-Data": init,
    "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "Origin": "https://myach43.github.io",
    "Referer": "https://myach43.github.io/",
})
try:
    r = urllib.request.urlopen(req, timeout=25)
    print("synthetic status:", r.status, "body:", r.read().decode()[:300])
except Exception as e:
    body = ""
    try:
        body = e.read().decode()[:300]
    except Exception:
        pass
    print("synthetic error:", type(e).__name__, str(e)[:200], "body:", body)
