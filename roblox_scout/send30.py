import os,json,urllib.request,datetime
from scout2 import GENRES,candidates,details,filt,votes
res={}
for g,k in GENRES.items(): res[g]=candidates(k)
allids=sorted({i for v in res.values() for i in v});d=filt(details(allids));V=votes(list(d))
for u,g in d.items():
    up,dn=V.get(u,(0,0));g["up"]=up;g["n"]=up+dn;g["pos"]=round(100*up/(up+dn)) if up+dn else None
picked=[];used=set()
for g in GENRES:
    rows=sorted([u for u in res[g] if u in d and u not in used],key=lambda u:d[u]["created"],reverse=True)[:10]
    for u in rows: used.add(u);picked.append((g,u))
rest=sorted([u for u in d if u not in used],key=lambda u:d[u]["created"],reverse=True)
for u in rest[:30-len(picked)]: picked.append(("other",u))
ts=datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
emb=[dict(title=("%s"%d[u]["name"])[:250],url=d[u]["url"],description="**%s** · CCU **%d** · visits %s · %s%% positive of %d votes\nowner %s (%s) · created %s"%(g,d[u]["ccu"],format(d[u]["visits"],","),d[u]["pos"],d[u]["n"],d[u]["owner"],d[u]["otype"],d[u]["created"])) for g,u in picked]
def post(p):
    r=urllib.request.Request(os.environ["WH"],json.dumps(p).encode(),{"Content-Type":"application/json","User-Agent":"scout"});return urllib.request.urlopen(r).status
print(len(emb),ts)
st=[post(dict(content="**%d Roblox games** · 5k–300k visits, 20+ CCU, created ≤30 days · snapshot %s · session time & Discord links not available"%(len(emb),ts)))]
for i in range(0,len(emb),10): st.append(post(dict(embeds=emb[i:i+10])))
print(st)
for g,u in picked: print(g,d[u]["name"][:35],d[u]["ccu"],d[u]["visits"],d[u]["pos"],d[u]["n"])
