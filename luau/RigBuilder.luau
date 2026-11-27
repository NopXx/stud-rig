--!nocheck
-- Reusable Style L creature rig builder for Roblox Studio.
-- Creates anchored stud-style Parts/WedgeParts joined with Weld and Motor6D (never WeldConstraint).

local RigBuilder = {}

function RigBuilder.validate(model: Model): (boolean, { string })
	local issues: { string } = {}
	if not model or not model:IsA("Model") then
		table.insert(issues, "Expected a Model instance")
		return false, issues
	end
	if not model.PrimaryPart then
		table.insert(issues, model.Name .. ": PrimaryPart is missing")
	end

	local partCount = 0
	for _, d in model:GetDescendants() do
		if d:IsA("BasePart") then
			partCount += 1
		elseif d:IsA("WeldConstraint") then
			table.insert(issues, model.Name .. ": WeldConstraint found (" .. d:GetFullName() .. "); use Weld instead")
		end
	end

	if partCount == 0 then
		table.insert(issues, model.Name .. ": Model has no BaseParts")
	else
		local cf, size = model:GetBoundingBox()
		local minY = cf.Y - size.Y * 0.5
		if math.abs(minY) >= 0.05 then
			table.insert(issues, string.format("%s: feet must touch Y = 0 (minY = %.3f)", model.Name, minY))
		end
	end

	local pivotPos = model:GetPivot().Position
	if pivotPos.Magnitude >= 1e-3 then
		table.insert(
			issues,
			string.format(
				"%s: pivot must sit at origin (got %.3f, %.3f, %.3f)",
				model.Name,
				pivotPos.X,
				pivotPos.Y,
				pivotPos.Z
			)
		)
	end

	return #issues == 0, issues
end

function RigBuilder.new(name: string, parentFolder: Instance?)
	local rig = Instance.new("Model")
	rig.Name = name
	local B = {}

	local function makePart(
		className: "Part" | "WedgePart",
		partName: string,
		size: Vector3,
		cf: CFrame,
		color: Color3,
		studs: boolean?,
		mat: Enum.Material?,
		transparency: number?
	): BasePart
		local p = Instance.new(className) :: BasePart
		p.Name = partName
		p.Size = size
		p.CFrame = cf
		p.Color = color
		p.Material = mat or (if studs then Enum.Material.Plastic else Enum.Material.SmoothPlastic)
		p.TopSurface = if studs then Enum.SurfaceType.Studs else Enum.SurfaceType.Smooth
		p.BottomSurface = Enum.SurfaceType.Smooth
		p.FrontSurface = Enum.SurfaceType.Smooth
		p.BackSurface = Enum.SurfaceType.Smooth
		p.LeftSurface = Enum.SurfaceType.Smooth
		p.RightSurface = Enum.SurfaceType.Smooth
		if transparency ~= nil and transparency > 0 then
			p.Transparency = transparency
		end
		p.Anchored = true
		p.CanCollide = false
		p.CanQuery = false
		p.CanTouch = false
		p.CastShadow = partName == "Body"
		p.Parent = rig
		return p
	end

	function B.blk(
		partName: string,
		size: Vector3,
		cf: CFrame,
		color: Color3,
		studs: boolean?,
		mat: Enum.Material?,
		transparency: number?
	): Part
		return makePart("Part", partName, size, cf, color, studs, mat, transparency) :: Part
	end

	function B.wedge(
		partName: string,
		size: Vector3,
		cf: CFrame,
		color: Color3,
		studs: boolean?,
		mat: Enum.Material?,
		transparency: number?
	): WedgePart
		return makePart("WedgePart", partName, size, cf, color, studs, mat, transparency) :: WedgePart
	end

	-- Weld (not WeldConstraint: those break when cloned and scaled with ScaleTo).
	function B.weld(parent: BasePart, child: BasePart)
		local w = Instance.new("Weld")
		w.Name = "RigWeld"
		w.Part0 = parent
		w.Part1 = child
		w.C0 = parent.CFrame:ToObjectSpace(child.CFrame)
		w.Parent = parent
	end

	-- Articulated Motor6D turning about world-space `pivot`.
	function B.motor(jointName: string, p0: BasePart, p1: BasePart, pivot: Vector3)
		local m = Instance.new("Motor6D")
		m.Name = jointName
		m.Part0 = p0
		m.Part1 = p1
		m.C0 = p0.CFrame:ToObjectSpace(CFrame.new(pivot))
		m.C1 = p1.CFrame:ToObjectSpace(CFrame.new(pivot))
		m.Parent = p0
	end

	function B.finish(body: BasePart): Model
		rig.PrimaryPart = body
		body.PivotOffset = body.CFrame:Inverse()
		if parentFolder then
			local old = parentFolder:FindFirstChild(name)
			if old then
				old:Destroy()
			end
			rig.Parent = parentFolder
		end
		return rig
	end

	function B.validate(): (boolean, { string })
		return RigBuilder.validate(rig)
	end

	return B
end

return RigBuilder
