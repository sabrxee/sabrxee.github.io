import json,re,urllib.request,time
H={"User-Agent":"Mozilla/5.0"}
def get(u):
    for i in range(3):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers=H),timeout=25))
        except Exception as e: err=str(e); time.sleep(1.5)
    return {"_err":err}
pat=re.compile(r'(?:https?://)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com/invite|dsc\.gg)/[A-Za-z0-9_-]+',re.I)
C=json.load(open('candidates.json'));res=[]
for i in range(0,len(C),50):
    ch=C[i:i+50]
    d=get("https://games.roblox.com/v1/games?universeIds="+",".join(str(g['universeId']) for g in ch)).get('data',[])
    D={x['id']:x for x in d}
    for g in ch:
        x=D.get(g['universeId']);
        if not x: continue
        cr=x['creator'];found=set(pat.findall(x.get('description') or ''));src=[]
        if found: src.append('game description')
        gd={}
        if cr['type']=='Group':
            gd=get(f"https://groups.roblox.com/v1/groups/{cr['id']}")
            f2=set(pat.findall(gd.get('description') or ''))
            if f2: src.append('group description'); found|=f2
            sl=get(f"https://groups.roblox.com/v1/groups/{cr['id']}/social-links")
            for s in sl.get('data',[]):
                if s.get('type')=='Discord': found.add(s['url']);src.append('group social link')
        res.append(dict(universeId=g['universeId'],placeId=g['rootPlaceId'],name=g['name'],ccu=x.get('playing'),created=x.get('created'),trend=g['trend'],creator=cr,discord=sorted(found),src=src,sl_err=(sl.get('errors') if cr['type']=='Group' else None)))
json.dump(res,open('discord_results.json','w'),indent=1)
print(len(res),'games;',sum(1 for r in res if r['discord']),'with discord;',sum(1 for r in res if r['creator']['type']=='Group'),'group-owned')
for r in res:
    if r['discord']:print(r['name'][:40],r['ccu'],r['created'],r['discord'],r['src'])
print(res[0].get('sl_err'),[r['sl_err'] for r in res if r['sl_err']][:1])
