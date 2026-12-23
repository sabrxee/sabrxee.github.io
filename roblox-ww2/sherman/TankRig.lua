-- ModuleScript. Put it beside ShermanPivots (a ModuleScript holding out/ShermanPivots.lua).
-- local rig = require(path.TankRig).build(workspace.Sherman, require(path.ShermanPivots))
local TankRig = {}

function TankRig.build(model: Model, pivots)
	local parts = {}
	for _, d in model:GetDescendants() do
		if d:IsA("BasePart") then parts[d.Name] = d end
	end
	local hull = assert(parts.Hull, "model has no part named Hull")
	-- model-space origin expressed in the world, taken from where the Hull was imported
	local origin = hull.CFrame * CFrame.new(-pivots._hullCenter)

	local rig = { model = model, parts = parts, motors = {}, base = {} }
	for name, info in pivots do
		if name == "_hullCenter" or not info.parent then continue end
		local child, parent = parts[name], parts[info.parent]
		if not (child and parent) then warn("TankRig: missing " .. name) continue end
		local joint = origin * CFrame.new(info.pivot)
		local m = Instance.new("Motor6D")
		m.Name, m.Part0, m.Part1 = name, parent, child
		m.C0 = parent.CFrame:ToObjectSpace(joint)
		m.C1 = child.CFrame:ToObjectSpace(joint)
		m.Parent = parent
		rig.motors[name], rig.base[name] = m, m.C0
		child.CanCollide, child.Massless, child.Anchored = false, true, false
	end
	model.PrimaryPart = hull

	local function set(name, rotation)
		rig.motors[name].C0 = rig.base[name] * rotation
	end
	-- angles in degrees
	function rig:traverse(yaw) set("Turret", CFrame.Angles(0, math.rad(yaw), 0)) end
	function rig:elevate(pitch) set("Mantlet", CFrame.Angles(math.rad(math.clamp(pitch, -10, 25)), 0, 0)) end
	function rig:recoil(studs) set("Barrel", CFrame.new(0, 0, studs)) end -- 0 .. 1.1
	-- open: 0 (shut) .. 1 (open)
	function rig:hatch(name, open)
		local a = math.rad(100) * math.clamp(open, 0, 1)
		local swing = {
			CommanderHatch = CFrame.Angles(a, 0, 0),
			LoaderHatch = CFrame.Angles(0, 0, a),
			DriverHatch = CFrame.Angles(0, a, 0), -- swings flat, like the real one
			AssistantHatch = CFrame.Angles(0, -a, 0),
			RearDoorL = CFrame.Angles(0, -a, 0),
			RearDoorR = CFrame.Angles(0, a, 0),
			EngineDeck = CFrame.Angles(-a * 0.6, 0, 0),
		}
		set(name, swing[name])
	end
	-- headlights and taillights
	function rig:lights(on)
		for _, name in { "HeadlightLLens", "HeadlightRLens", "TaillightLLens", "TaillightRLens" } do
			local lens = parts[name]
			local head = name:sub(1, 4) == "Head"
			lens:SetAttribute("Texture", lens:GetAttribute("Texture") or lens.TextureID)
			lens.TextureID = on and "" or lens:GetAttribute("Texture")
			lens.Material = on and Enum.Material.Neon or Enum.Material.Glass
			lens.Color = head and Color3.fromRGB(255, 236, 190) or Color3.fromRGB(200, 30, 20)
			local light = lens:FindFirstChildOfClass("SpotLight")
			if head and not light then
				light = Instance.new("SpotLight")
				light.Face, light.Range, light.Angle, light.Brightness = Enum.NormalId.Front, 60, 70, 3
				light.Parent = lens
			end
			if light then light.Enabled = on end
		end
	end
	-- camera CFrame just outside a periscope ("Driver", "Assistant", "Gunner", "Loader")
	function rig:viewFrom(seat)
		local glass = parts[seat .. "PeriscopeGlass"]
		return glass.CFrame * CFrame.new(0, 0, -0.15)
	end
	-- distance in studs driven by each side
	function rig:spinWheels(left, right)
		for name in rig.motors do
			local kind, side = name:match("^(%a-)([LR])%d*$")
			local radius = ({ RoadWheel = 0.94, Sprocket = 1.13, Idler = 0.95, Roller = 0.36 })[kind]
			if radius then
				set(name, CFrame.Angles(-(side == "L" and left or right) / radius, 0, 0))
			end
		end
	end
	return rig
end

return TankRig
