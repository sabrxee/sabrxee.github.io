import json,csv
meta=json.load(open('meta.json'));C={g['universeId']:g for g in json.load(open('candidates.json'))}
picks={10779710128:("ragdoll/fling","'Fling for Animals' ragdoll-physics format, very new"),
10779475723:("tycoon","Tycoon + [BETA] tag, rave theme"),
10779425657:("99 Nights survival","Rides the '99 Nights' horror-survival wave (Jupiter twist)"),
10779223023:("horror/backrooms","Escape + Backrooms horror, beta test"),
10779221956:("horror/anomaly","Anomaly-recording horror, matches Scary Shawarma Kiosk: the Anomaly trend"),
10778238205:("brainrot","Plain 'BRAINROT' title, top trend of 2026"),
10777982388:("grow-a","'Grow A ...' naming pattern (Grow a Garden spinoff)"),
10777859388:("obby","Parkour obby, short-session obby format"),
10774778553:("ragdoll","Explicit (Ragdoll) in title, beta testing"),
10774540097:("horror/backrooms","Backrooms horror with a job-sim hook"),
10774521907:("anomaly","Sell Lemonade + [Anomaly] hybrid, trend-mashup"),
10773624918:("anomaly/seasonal","Anomaly game with XMAS seasonal update"),
10772472189:("tycoon","Island tycoon, classic genre"),
10772961822:("tower defense","Balloons TD, TD genre revival"),
10769819961:("tycoon","Zoo Tycoon [BETA]"),
10765426935:("steal-a/brainrot","'Steal a ...' pattern (Steal a Brainrot clone)"),
10774715504:("99 Nights survival","'100 Nights on the Train' variant of 99 Nights"),
10778638511:("simulator/fishing","Fishing sim with codes, fishing sims are trending"),
10769246086:("obby","'Parkour For Eggs' obby+egg hatching hybrid"),
10003312058:("brainrot","'Be a Hole for Brainrots' brainrot + hole game mashup")}
rows=[]
for u,(t,r) in picks.items():
    g=C[u];rows.append([g['name'].strip(),f"https://www.roblox.com/games/{g['rootPlaceId']}",f"{g['playerCount']} (snapshot {meta['ts']})",'',t,r+"; created <=~28d inferred from universeId (exact date unavailable)"])
w=csv.writer(open('roblox_scout_list.csv','w',newline='',encoding='utf-8'))
w.writerow(["game name","Roblox place link","CCU (snapshot)","creation date","trend matched","reason for the pick"]);w.writerows(rows)
for r in rows:print('-',r[0],r[1],'CCU',r[2].split()[0],'|',r[4])
