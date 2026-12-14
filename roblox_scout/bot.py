"""Discord bot: /findgames -> posts ~20 new small Roblox games. Needs DISCORD_BOT_TOKEN env var. Run: python bot.py"""
import os,asyncio,discord
from discord import app_commands
from finder import find_games
class C(discord.Client):
    def __init__(s): super().__init__(intents=discord.Intents.default()); s.tree=app_commands.CommandTree(s)
    async def setup_hook(s): await s.tree.sync()
c=C()
@c.tree.command(name="findgames",description="Find ~20 new (<30 days), tiny (<20 CCU) Roblox games matching current trends")
@app_commands.describe(count="How many games (default 20)")
async def findgames(i:discord.Interaction,count:app_commands.Range[int,1,40]=20):
    await i.response.defer(thinking=True)
    games,ts=await asyncio.to_thread(find_games,count)
    if not games: return await i.followup.send("No matches right now.")
    await i.followup.send(f"**{len(games)} new Roblox games** (CCU snapshot {ts}; Discord links not verified)")
    for k in range(0,len(games),10):
        await i.followup.send(embeds=[discord.Embed(title=g["name"][:250],url=g["url"],description=f"CCU **{g['ccu']}** · created {g['created']} · {g['trend']}\n{g['desc']}"[:400]) for g in games[k:k+10]])
c.run(os.environ["DISCORD_BOT_TOKEN"])
