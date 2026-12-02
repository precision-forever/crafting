-- Precision Crafting exporter
-- Open each of your profession windows once, then type /pc to get a line
-- you can paste into the Import box on https://precision-forever.github.io/crafting/
--
-- Export format (one line):
--   PCX1|<Character>|<Profession>:i<itemID>,s<spellID>,...|<Profession>:...
--   i = the item the recipe makes, s = the recipe's spell (used for enchants)

local ADDON = ...
PrecisionCraftingDB = PrecisionCraftingDB or {}

local function msg(text)
  DEFAULT_CHAT_FRAME:AddMessage("|cfff0c35aPrecision Crafting:|r " .. text)
end

-- Name of the profession currently shown in the profession window
-- Is the open profession window someone else's (linked, guild or NPC)?
local function viewingOther()
  local C = C_TradeSkillUI
  if C then
    for _, f in ipairs({ "IsTradeSkillLinked", "IsTradeSkillGuild", "IsTradeSkillGuildMember", "IsNPCCrafting" }) do
      if C[f] and C[f]() then return true end
    end
  end
  if IsTradeSkillLinked and IsTradeSkillLinked() then return true end
  return false
end

-- Names of the professions this character has, or nil if the client can't tell us
local function knownProfessions()
  local set, any = {}, false
  if GetProfessions and GetProfessionInfo then
    for _, idx in pairs({ GetProfessions() }) do
      local name = idx and GetProfessionInfo(idx)
      if name then set[name] = true; any = true end
    end
  end
  if not any and GetNumSkillLines and GetSkillLineInfo then
    for i = 1, GetNumSkillLines() do
      local name, header = GetSkillLineInfo(i)
      if name and not header then set[name] = true; any = true end
    end
  end
  return any and set or nil
end

-- Drop saved professions this character doesn't have (e.g. from an older
-- version that saved a linked window)
local function pruneSaved()
  local known = knownProfessions()
  if not known then return end
  for prof in pairs(PrecisionCraftingDB) do
    if not known[prof] then PrecisionCraftingDB[prof] = nil end
  end
end

local function currentProfession()
  if C_TradeSkillUI and C_TradeSkillUI.GetBaseProfessionInfo then
    local info = C_TradeSkillUI.GetBaseProfessionInfo()
    if info then
      local name = info.parentProfessionName or info.professionName
      if name and name ~= "" then return name end
    end
  end
  if GetTradeSkillLine then
    local name = GetTradeSkillLine()
    if name and name ~= "UNKNOWN" then return name end
  end
  return nil
end

-- Modern profession window (C_TradeSkillUI)
local function scanModern()
  if not (C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs) then return nil end
  local ids = C_TradeSkillUI.GetAllRecipeIDs()
  if not ids or #ids == 0 then return nil end
  local out = {}
  for _, recipeID in ipairs(ids) do
    local info = C_TradeSkillUI.GetRecipeInfo and C_TradeSkillUI.GetRecipeInfo(recipeID)
    if info and info.learned then
      local itemID
      if C_TradeSkillUI.GetRecipeOutputItemData then
        local ok, data = pcall(C_TradeSkillUI.GetRecipeOutputItemData, recipeID)
        if ok and data then itemID = data.itemID end
      end
      out[#out + 1] = itemID and ("i" .. itemID) or ("s" .. recipeID)
    end
  end
  return out
end

-- Older profession window (GetTradeSkill* / GetCraft* for enchanting)
local function scanClassic()
  local out = {}
  if GetNumTradeSkills then
    for i = 1, GetNumTradeSkills() do
      local _, kind = GetTradeSkillInfo(i)
      if kind and kind ~= "header" then
        local link = GetTradeSkillItemLink(i)
        local itemID = link and link:match("item:(%d+)")
        local spellID = link and link:match("enchant:(%d+)")
        if itemID then out[#out + 1] = "i" .. itemID
        elseif spellID then out[#out + 1] = "s" .. spellID end
      end
    end
  end
  if GetNumCrafts and (GetCraftDisplaySkillLine == nil or GetCraftDisplaySkillLine()) then
    for i = 1, GetNumCrafts() do
      local _, _, kind = GetCraftInfo(i)
      if kind and kind ~= "header" then
        local link = GetCraftItemLink(i)
        local spellID = link and link:match("enchant:(%d+)")
        local itemID = link and link:match("item:(%d+)")
        if spellID then out[#out + 1] = "s" .. spellID
        elseif itemID then out[#out + 1] = "i" .. itemID end
      end
    end
  end
  return #out > 0 and out or nil
end

local function scan()
  pruneSaved()
  if viewingOther() then return end
  local prof = currentProfession()
  if not prof then return end
  local known = knownProfessions()
  if known and not known[prof] then return end
  local recipes = scanModern() or scanClassic()
  if not recipes or #recipes == 0 then return end
  PrecisionCraftingDB[prof] = recipes
  return prof, #recipes
end

-- Forever names are first and last: the last name comes back as the second value
local function playerName()
  local first, last = UnitFullName("player")
  first = first or UnitName("player")
  if last and last ~= "" then return first .. " " .. last end
  return first
end

local function exportLine()
  local parts = { "PCX1", playerName() }
  local profs = {}
  for prof in pairs(PrecisionCraftingDB) do profs[#profs + 1] = prof end
  table.sort(profs)
  for _, prof in ipairs(profs) do
    parts[#parts + 1] = prof .. ":" .. table.concat(PrecisionCraftingDB[prof], ",")
  end
  return table.concat(parts, "|"), #profs
end

-- Copy window
local frame
local function showExport()
  scan() -- pick up the open window if there is one
  local line, count = exportLine()
  if count == 0 then
    msg("open each of your profession windows once, then type /pc again.")
    return
  end
  if not frame then
    frame = CreateFrame("Frame", "PrecisionCraftingExport", UIParent, "BackdropTemplate")
    frame:SetSize(520, 230)
    frame:SetPoint("CENTER")
    frame:SetFrameStrata("DIALOG")
    frame:SetMovable(true)
    frame:EnableMouse(true)
    frame:RegisterForDrag("LeftButton")
    frame:SetScript("OnDragStart", frame.StartMoving)
    frame:SetScript("OnDragStop", frame.StopMovingOrSizing)
    if frame.SetBackdrop then
      frame:SetBackdrop({
        bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background",
        edgeFile = "Interface\\DialogFrame\\UI-DialogBox-Border",
        tile = true, tileSize = 32, edgeSize = 32,
        insets = { left = 11, right = 12, top = 12, bottom = 11 },
      })
    end
    frame.title = frame:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    frame.title:SetPoint("TOP", 0, -18)
    frame.hint = frame:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    frame.hint:SetPoint("TOP", frame.title, "BOTTOM", 0, -6)
    frame.hint:SetText("Press Ctrl+C to copy, then paste it into Import on the site.")
    -- Scrolling multi-line box with no length limit: a single-line box shows
    -- nothing when the export is long (hundreds of recipes)
    local scroll = CreateFrame("ScrollFrame", nil, frame, "UIPanelScrollFrameTemplate")
    scroll:SetPoint("TOPLEFT", frame, "TOPLEFT", 22, -62)
    scroll:SetPoint("BOTTOMRIGHT", frame, "BOTTOMRIGHT", -40, 46)
    frame.box = CreateFrame("EditBox", nil, scroll)
    frame.box:SetMultiLine(true)
    frame.box:SetMaxLetters(0)
    if frame.box.SetMaxBytes then frame.box:SetMaxBytes(0) end
    frame.box:SetFontObject(ChatFontNormal)
    frame.box:SetWidth(450)
    frame.box:SetHeight(120)
    frame.box:SetAutoFocus(true)
    scroll:SetScrollChild(frame.box)
    frame.box:SetScript("OnEscapePressed", function() frame:Hide() end)
    frame.box:SetScript("OnTextChanged", function(self, user) if user then self:SetText(frame.line); self:HighlightText() end end)
    local close = CreateFrame("Button", nil, frame, "UIPanelButtonTemplate")
    close:SetSize(90, 22)
    close:SetPoint("BOTTOM", 0, 16)
    close:SetText(CLOSE or "Close")
    close:SetScript("OnClick", function() frame:Hide() end)
    tinsert(UISpecialFrames, "PrecisionCraftingExport")
  end
  local profs = {}
  for prof, list in pairs(PrecisionCraftingDB) do profs[#profs + 1] = prof .. " (" .. #list .. ")" end
  table.sort(profs)
  frame.title:SetText("Precision Crafting: " .. table.concat(profs, ", "))
  frame.line = line
  frame:Show()
  frame.box:SetText(line)
  frame.box:SetFocus()
  frame.box:HighlightText()
end

-- Save recipes whenever a profession window is opened or updated
local saved = {}
local ev = CreateFrame("Frame")
for _, e in ipairs({ "TRADE_SKILL_SHOW", "TRADE_SKILL_LIST_UPDATE", "TRADE_SKILL_DATA_SOURCE_CHANGED", "CRAFT_SHOW", "CRAFT_UPDATE" }) do
  pcall(ev.RegisterEvent, ev, e)
end
ev:SetScript("OnEvent", function()
  C_Timer.After(0.5, function()
    local prof, n = scan()
    if prof and saved[prof] ~= n then
      saved[prof] = n
      msg(("saved %d %s recipes. Type |cffffffff/pc|r to export."):format(n, prof))
    end
  end)
end)

SLASH_PRECISIONCRAFTING1 = "/pc"
SLASH_PRECISIONCRAFTING2 = "/precisioncrafting"
SlashCmdList.PRECISIONCRAFTING = function(arg)
  if arg == "reset" then
    wipe(PrecisionCraftingDB)
    msg("cleared saved recipes. Open your profession windows again.")
    return
  end
  showExport()
end
