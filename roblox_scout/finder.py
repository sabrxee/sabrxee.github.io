"""Core finder: new (<=30d) Roblox games with CCU<20 matching trend keywords. Returns verified created date + CCU."""
import json,time,uuid,datetime,urllib.request,urllib.parse
H={"User-Agent":"Mozilla/5.0"}
KW={"ragdoll":"ragdoll","obby":"obby","tycoon":"tycoon","simulator":"simulator","horror":"horror","brainrot":"brainrot","steal a":"steal-a/brainrot","escape":"escape","anomaly":"anomaly","fling":"ragdoll/fling","tower defense":"tower defense","fishing":"simulator/fishing","grow a":"grow-a","clicker":"simulator","backrooms":"horror/backrooms","parkour":"obby","99 nights":"99 nights survival","pet":"simulator","sword":"fighting"}
def get(u):
    for i in range(3):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=25))
        except Exception: time.sleep(1.5)
    return {}
def find_games(n=20,max_ccu=5000,days=30):
    sid=str(uuid.uuid4());seen={}
    for kw,trend in KW.items():
        for q in (kw,kw+" new",kw+" [beta]"):
            d=get("https://apis.roblox.com/search-api/omni-search?searchQuery=%s&sessionId=%s&pageType=all"%(urllib.parse.quote(q),sid))
            for grp in d.get("searchResults",[]):
                for g in grp.get("contents",[]):
                    if g.get("contentType")=="Game" and g["universeId"] not in seen and g["playerCount"]<=max_ccu: seen[g["universeId"]]=(g,trend)
    ids=sorted(seen,reverse=True)  # newest universe ids first
    now=datetime.datetime.now(datetime.timezone.utc);out=[]
    for i in range(0,len(ids),50):
        for x in get("https://games.roblox.com/v1/games?universeIds="+",".join(map(str,ids[i:i+50]))).get("data",[]):
            c=datetime.datetime.fromisoformat(x["created"].replace("Z","+00:00"))
            if (now-c).days<=days and x["playing"]<=max_ccu:
                out.append(dict(name=x["name"].strip(),url="https://www.roblox.com/games/%d"%x["rootPlaceId"],ccu=x["playing"],created=c.date().isoformat(),trend=seen[x["id"]][1],owner=(x.get('creator') or {}).get('name',''),otype=(x.get('creator') or {}).get('type',''),visits=x.get('visits'),fav=x.get('favoritedCount'),desc=(x.get("description") or "")[:120].replace("\n"," ")))
    out.sort(key=lambda r:(r["ccu"]>=100,r["ccu"]),reverse=True)  # 100+ CCU first, then by CCU
    return out[:n],now.strftime("%Y-%m-%d %H:%M UTC")
