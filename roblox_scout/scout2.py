"""Filtered scout: visits 5k-300k, CCU>=20, by genre; fresh (newest) and rising (multi-reading growth)."""
import json,time,uuid,datetime,urllib.parse,sys
from finder import get
GENRES={"simulator":["simulator","clicker","pet","fishing","grow a","mining"],
"tycoon":["tycoon","factory","empire","idle"],
"other":["obby","escape","horror","ragdoll","brainrot","steal a","tower defense","fighting","anomaly","99 nights","survival","parkour"]}
def candidates(kws,min_ccu=20):
    sid=str(uuid.uuid4());ids=set()
    for kw in kws:
        for q in (kw,kw+" new",kw+" [beta]",kw+" update"):
            d=get("https://apis.roblox.com/search-api/omni-search?searchQuery=%s&sessionId=%s&pageType=all"%(urllib.parse.quote(q),sid))
            for grp in d.get("searchResults",[]):
                for g in grp.get("contents",[]):
                    if g.get("contentType")=="Game" and g["playerCount"]>=min_ccu: ids.add(g["universeId"])
    return sorted(ids,reverse=True)
def details(ids):
    out={}
    for i in range(0,len(ids),50):
        for x in get("https://games.roblox.com/v1/games?universeIds="+",".join(map(str,ids[i:i+50]))).get("data",[]): out[x["id"]]=x
    return out
def votes(ids):
    v={}
    for i in range(0,len(ids),50):
        for x in get("https://games.roblox.com/v1/games/votes?universeIds="+",".join(map(str,ids[i:i+50]))).get("data",[]): v[x["id"]]=(x["upVotes"],x["downVotes"])
    return v
def filt(d,days=30,vmin=5000,vmax=300000,cmin=20):
    now=datetime.datetime.now(datetime.timezone.utc);r={}
    for u,x in d.items():
        c=datetime.datetime.fromisoformat(x["created"].replace("Z","+00:00"))
        if (now-c).days<=days and vmin<=x["visits"]<=vmax and x["playing"]>=cmin: r[u]=dict(name=x["name"].strip(),url="https://www.roblox.com/games/%d"%x["rootPlaceId"],ccu=x["playing"],visits=x["visits"],fav=x.get("favoritedCount"),created=c.date().isoformat(),owner=(x.get("creator") or {}).get("name",""),otype=(x.get("creator") or {}).get("type",""))
    return r
if __name__=="__main__":
    readings=int(sys.argv[1]) if len(sys.argv)>1 else 3;gap=int(sys.argv[2]) if len(sys.argv)>2 else 60
    res={}
    for gname,kws in GENRES.items():
        ids=candidates(kws);res[gname]=dict(ids=ids,snaps=[])
    allids=sorted({i for g in res.values() for i in g["ids"]})
    snaps=[]
    for n in range(readings):
        if n: time.sleep(gap)
        d=details(allids);snaps.append((datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S"),filt(d)))
    V=votes(allids)
    for _,sn in snaps:
        for u,g in sn.items():
            up,dn=V.get(u,(0,0));g["up"]=up;g["down"]=dn;g["pos"]=round(100*up/(up+dn)) if up+dn else None
    json.dump(dict(res=res,snaps=snaps),open("scout2_out.json","w"))
    last=snaps[-1][1];first=snaps[0][1]
    for gname in GENRES:
        ids=[i for i in res[gname]["ids"] if i in last]
        print("\n== %s: fresh (newest) =="%gname)
        for u in sorted(ids,key=lambda u:last[u]["created"],reverse=True)[:8]:
            g=last[u];print(g["created"],g["ccu"],g["visits"],"%s%% of %d votes"%(g["pos"],g["up"]+g["down"]),g["owner"],g["name"][:40],g["url"])
        print("== %s: rising (CCU readings %s) =="%(gname,[s[0] for s in snaps]))
        rows=[]
        for u in ids:
            seq=[s[1][u]["ccu"] for s in snaps if u in s[1]]
            if len(seq)==len(snaps) and len(seq)>1:
                nd=all(b>=a for a,b in zip(seq,seq[1:])) and seq[-1]>seq[0]
                rows.append((seq[-1]-seq[0],nd,seq,last[u]))
        for dlt,nd,seq,g in sorted(rows,key=lambda r:-r[0])[:5]:
            print(("HOLDS " if nd else "mixed "),seq,"visits",g["visits"],"%s%% of %d votes"%(g["pos"],g["up"]+g["down"]),g["owner"],g["name"][:35],g["url"])
