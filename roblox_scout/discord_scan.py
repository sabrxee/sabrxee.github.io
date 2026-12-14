import csv,re,urllib.request,json
rows=list(csv.reader(open('roblox_scout_list.csv',encoding='utf-8')))
pat=re.compile(r'(?:discord\.gg|discord(?:app)?\.com/invite|dsc\.gg)/[A-Za-z0-9_-]+',re.I)
out={}
for r in rows[1:]:
    pid=r[1].rsplit('/',1)[1]
    try: h=urllib.request.urlopen(urllib.request.Request(r[1],headers={"User-Agent":"Mozilla/5.0"}),timeout=25).read().decode('utf8','ignore')
    except Exception as e: out[r[0]]=('ERR',str(e));continue
    h=h.replace('\\/','/')
    out[r[0]]=sorted(set(pat.findall(h)))+(['(page mentions discord)'] if 'discord' in h.lower() and not pat.search(h) else [])
    print(r[0][:40],out[r[0]])
json.dump(out,open('discord_scan.json','w'),indent=1)
