-- Fire explosion: paste into the Studio Command Bar.
-- Upload the PNGs, then put their ids here (0 = built-in Roblox textures).
local MAIN_ID, DETAIL_ID, WARP_ID = 0, 0, 0

local function tex(id, fallback) return id ~= 0 and ("rbxassetid://" .. id) or fallback end
local FIRE = "rbxasset://textures/particles/fire_main.dds"
local SPARK = "rbxasset://textures/particles/sparkles_main.dds"
local SMOKE = "rbxasset://textures/particles/smoke_main.dds"
local function NS(...) local t = {} for _, k in ipairs({...}) do t[#t+1] = NumberSequenceKeypoint.new(k[1], k[2]) end return NumberSequence.new(t) end
local function CS(...) local t = {} for _, k in ipairs({...}) do t[#t+1] = ColorSequenceKeypoint.new(k[1], Color3.fromRGB(k[2], k[3], k[4])) end return ColorSequence.new(t) end
local R = NumberRange.new

local old = workspace:FindFirstChild("FireExplosion"); if old then old:Destroy() end
local part = Instance.new("Part")
part.Name, part.Anchored, part.CanCollide, part.Transparency = "FireExplosion", true, false, 1
part.Size, part.Position = Vector3.new(1, 1, 1), Vector3.new(0, 5, 0)
local att = Instance.new("Attachment", part)

local missing = {}
local function emitter(name, count, delay, props)
	local e = Instance.new("ParticleEmitter")
	e.Name, e.Enabled, e.Rate, e.LightInfluence = name, false, 0, 0
	e:SetAttribute("EmitCount", count); e:SetAttribute("EmitDelay", delay)
	for k, v in pairs(props) do e[k] = v end
	-- New texture pipeline: only applied if this Studio version has these names.
	if name == "Fireball" then
		for prop, id in pairs({ DetailContent = DETAIL_ID, WarpContent = WARP_ID }) do
			if id ~= 0 and not pcall(function() e[prop] = Content.fromUri("rbxassetid://" .. id) end) then missing[prop] = true end
		end
		if not pcall(function() e.AlphaErosion = NS({0,0},{0.5,0.15},{1,0.9}) end) then missing.AlphaErosion = true end
	end
	e.Parent = att
end

emitter("Flash", 2, 0, { Texture = SPARK, Lifetime = R(0.18), Speed = R(0), Rotation = R(0, 360), LightEmission = 1, Brightness = 5,
	Size = NS({0,6},{0.3,18},{1,0}), Transparency = NS({0,0},{0.6,0.2},{1,1}), Color = CS({0,255,250,220},{1,255,170,30}), ZOffset = 2 })
emitter("Fireball", 24, 0.08, { Texture = tex(MAIN_ID, FIRE), Lifetime = R(0.6, 0.95), Speed = R(10, 22), Drag = 5,
	SpreadAngle = Vector2.new(180, 180), Rotation = R(0, 360), RotSpeed = R(-60, 60), Acceleration = Vector3.new(0, 5, 0),
	LightEmission = 0.55, Brightness = 2.5, Size = NS({0,3},{0.2,7},{0.6,8},{1,6}), Transparency = NS({0,0},{0.65,0.1},{1,1}),
	Color = CS({0,255,240,170},{0.18,255,180,25},{0.45,255,90,0},{0.75,180,18,0},{1,50,8,4}) })
emitter("Smoke", 14, 0.2, { Texture = tex(MAIN_ID, SMOKE), Lifetime = R(0.9, 1.3), Speed = R(9, 18), Drag = 4,
	SpreadAngle = Vector2.new(180, 180), Rotation = R(0, 360), Acceleration = Vector3.new(0, 6, 0), ZOffset = -2,
	Size = NS({0,3},{0.4,7},{1,8}), Transparency = NS({0,0.25},{0.6,0.5},{1,1}), Color = CS({0,75,32,25},{1,28,18,22}) })
emitter("Sparks", 80, 0.06, { Texture = SPARK, Lifetime = R(0.5, 1.1), Speed = R(30, 60), Drag = 4, SpreadAngle = Vector2.new(180, 180),
	Acceleration = Vector3.new(0, -30, 0), Orientation = Enum.ParticleOrientation.VelocityParallel, Squash = NS({0,1.8},{1,0.5}),
	LightEmission = 1, Brightness = 5, Size = NS({0,0.8},{1,0}), Color = CS({0,255,235,140},{1,255,110,10}) })

local light = Instance.new("PointLight", att)
light.Color, light.Range, light.Brightness = Color3.fromRGB(255, 130, 30), 40, 0

local play = Instance.new("Script", part)
play.Name, play.RunContext = "Play", Enum.RunContext.Client
play.Source = [[
local att = script.Parent.Attachment
while true do
	for _, e in att:GetChildren() do
		if e:IsA("ParticleEmitter") then task.delay(e:GetAttribute("EmitDelay"), e.Emit, e, e:GetAttribute("EmitCount")) end
	end
	att.PointLight.Brightness = 8
	game:GetService("TweenService"):Create(att.PointLight, TweenInfo.new(0.8), { Brightness = 0 }):Play()
	task.wait(2.5)
end
]]
part.Parent = workspace
game:GetService("Selection"):Set({ part })
for prop in pairs(missing) do warn("Set " .. prop .. " by hand in Properties; this script could not set it.") end
print("FireExplosion built. Press Play to see it loop.")
