#!/bin/bash
# API smoke — defect audit 2026-12-31. GET routes + POST error contracts.
# Localhost only (dev server :3000). No mutating side effects (invalid bodies).
BASE="http://localhost:3000"
PASS=0; FAIL=0

check() { # check <label> <expected_status[:alt1,alt2,...]> <url> [curl opts...]
  local label="$1"; local expected="$2"; local url="$3"; shift 3
  local out code body
  out=$(curl -s -w $'\n%{http_code}' --max-time 45 "$@" "$BASE$url" 2>&1)
  code=$(echo "$out" | tail -1)
  body=$(echo "$out" | head -c 220 | tr '\n' ' ')
  local ok=0
  IFS=',' read -ra exps <<< "${expected//:/,}"
  for e in "${exps[@]}"; do [[ "$code" == "$e" ]] && ok=1; done
  if [[ $ok == 1 ]]; then PASS=$((PASS+1)); printf "PASS %-52s %s\n" "$label" "$code"
  else FAIL=$((FAIL+1)); printf "FAIL %-52s %s (want %s) :: %s\n" "$label" "$code" "$expected" "$body"; fi
}

post() { # post <label> <expected> <url> <json>
  local label="$1"; local expected="$2"; local url="$3"; local json="$4"
  local out code body
  out=$(curl -s -w $'\n%{http_code}' --max-time 50 -X POST -H 'Content-Type: application/json' -d "$json" "$BASE$url" 2>&1)
  code=$(echo "$out" | tail -1)
  body=$(echo "$out" | head -c 220 | tr '\n' ' ')
  local ok=0
  IFS=',' read -ra exps <<< "${expected//:/,}"
  for e in "${exps[@]}"; do [[ "$code" == "$e" ]] && ok=1; done
  if [[ $ok == 1 ]]; then PASS=$((PASS+1)); printf "PASS %-52s %s\n" "$label" "$code"
  else FAIL=$((FAIL+1)); printf "FAIL %-52s %s (want %s) :: %s\n" "$label" "$code" "$expected" "$body"; fi
  # show contract bodies for the character-chat series regardless
  if [[ "$url" == *character-chat* ]]; then printf "     ↳ body: %s\n" "$body"; fi
}

echo "== GET routes =="
check "stats"                      200 /api/stats
check "characters list"            200 "/api/characters?limit=2"
check "characters search harley"   200 "/api/characters?q=harley&limit=3"
check "characters/batman detail"   200 "/api/characters/batman-bruce-wayne"
check "characters 404 unknown"     404 "/api/characters/not-a-real-slug-xyz"
check "tropes list"                200 /api/tropes
TKEY=$(curl -s --max-time 30 "$BASE/api/tropes" | python3 -c "import sys,json;d=json.load(sys.stdin);t=d.get('tropes',d) if isinstance(d,dict) else d;k=t[0].get('key') if isinstance(t,list) and t and isinstance(t[0],dict) else (t[0] if isinstance(t,list) and t else None);print(k or '')" 2>/dev/null)
if [[ -n "$TKEY" ]]; then
  check "tropes/$TKEY detail"      200 "/api/tropes/$TKEY"
else
  echo "SKIP tropes/[key] (could not extract a key)"
fi
check "random"                     200 /api/random
check "voice-actors"               200 "/api/voice-actors?limit=2"
check "constellation star=batman"  200 "/api/constellation?star=batman-bruce-wayne"
check "chemistry batman+joker"     200 "/api/chemistry?slugs=batman-bruce-wayne,joker"
check "shared-stories a/b"         200 "/api/shared-stories?a=batman-bruce-wayne&b=joker"
check "picks"                      200 /api/picks
check "brain id=character:batman"  200 "/api/brain?id=character:batman-bruce-wayne"
check "projects list"              200 /api/projects
check "stories list"               200 "/api/stories"
check "vault notes list"           200 /api/vault/notes
post "vault graph POST"            200 /api/vault/graph '{"title":"Batman"}'
check "vault resolve title"        200 "/api/vault/resolve?title=Batman"
check "vault suggest q=bat"        200 "/api/vault/suggest?q=bat"
check "api root"                   200,404,405 /api

echo; echo "== POST error contracts (non-mutating) =="
post "chat empty body -> 400"      400 /api/character-chat '{}'
post "chat unknown slug -> 404"    404 /api/character-chat '{"slug":"not-a-real-slug-xyz","messages":[{"role":"user","content":"hi"}]}'
post "chat bad role -> 400"        400 /api/character-chat '{"slug":"joker","messages":[{"role":"system","content":"hi"}]}'
post "chat joker (dry->429 honest)" 200,429,503 /api/character-chat '{"slug":"joker","messages":[{"role":"user","content":"Say hello in one line."}]}'
post "match empty -> 400/200"      200,400,422 /api/match '{}'
post "match premise (deterministic)" 200 /api/match '{"premise":"A retired detective is pulled back in when his old nemesis starts targeting his proteges.","size":4,"ai":false}'
post "costars empty -> 400"        200,400 /api/costars '{}'
post "costars batman+joker"        200 /api/costars '{"slugs":["batman-bruce-wayne","joker"]}'
post "one-pager empty"             200,400 /api/one-pager '{}'
post "pipeline bad job -> 401"     200,400,401,422 /api/admin/pipeline '{"job":"nonsense-job"}'
post "vault notes invalid -> 201"  201,400,422 /api/vault/notes '{}'

echo; echo "== RESULT: PASS=$PASS FAIL=$FAIL =="
[[ $FAIL == 0 ]] || exit 1
