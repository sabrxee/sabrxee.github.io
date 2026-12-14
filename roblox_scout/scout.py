#!/usr/bin/env python3
"""Roblox scout: finds small new games via apis.roblox.com omni-search (games.roblox.com is blocked here).
Creation date is NOT exposed by any reachable endpoint, so it is left blank; recency is inferred from universeId
>= MIN_UID (the lowest universeId on the 'Up-and-Coming' chart, defined by Roblox as published <=28 days ago)."""
import json,csv,time,uuid,datetime,urllib.request,urllib.parse,sys
H={"User-Agent":"Mozilla/5.0"}
def get(u):
    for i in range(4):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=25))
        except Exception as e: time.sleep(2*(i+1))
    return {}
sid=str(uuid.uuid4())
chart=get("https://apis.roblox.com/explore-api/v1/get-sort-content?sessionId=%s&sortId=up-and-coming&device=computer&country=all"%sid).get("games",[])
MIN_UID=min(g["universeId"] for g in chart)
TRENDS={"ragdoll":"ragdoll","obby":"obby","tycoon":"tycoon","simulator":"simulator","horror":"horror","brainrot":"brainrot","steal a":"steal-a/brainrot","escape":"escape","anomaly":"horror/anomaly","scary":"horror","fling":"ragdoll/fling","tower defense":"tower defense","fishing":"simulator","grow a":"grow-a","clicker":"simulator","backrooms":"horror","parkour":"obby","survive":"survival","battlegrounds":"fighting","sword":"fighting","pet":"simulator","99 nights":"survival"}
seen={}
for kw,trend in TRENDS.items():
    for q in {kw,kw+" new",kw+" [beta]",kw+" 2026"}:
        d=get("https://apis.roblox.com/search-api/omni-search?searchQuery=%s&sessionId=%s&pageType=all"%(urllib.parse.quote(q),sid))
        for grp in d.get("searchResults",[]):
            for g in grp.get("contents",[]):
                if g.get("contentType")!="Game": continue
                u=g["universeId"]
                if u in seen: continue
                seen[u]=dict(g,trend=trend)
        time.sleep(.3)
ts=datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC")
rows=[g for g in seen.values() if g["universeId"]>=MIN_UID and g["playerCount"]<20]
print("scanned",len(seen),"candidates",len(rows),"MIN_UID",MIN_UID,file=sys.stderr)
json.dump(rows,open("candidates.json","w"),indent=1)
open("meta.json","w").write(json.dumps({"ts":ts,"min_uid":MIN_UID}))
