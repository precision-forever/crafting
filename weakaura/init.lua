-- Precision Crafting export (WeakAura "On Init")
-- Saves your known recipes whenever a profession window opens, and adds an
-- "Export recipes" button to the profession window. The button shows one line
-- to paste into Import on https://precision-forever.github.io/crafting/
--
-- Export format: PCX1|<Character>|<Profession>:i<itemID>,s<spellID>,...|...
local env = aura_env
env.saved = env.saved or {}
env.saved.recipes = env.saved.recipes or {}
local db = env.saved.recipes

local function msg(text)
  -- ForeverAuras doesn't allow DEFAULT_CHAT_FRAME:AddMessage from auras; print is allowed
  print("|cfff0c35aPrecision Crafting:|r " .. text)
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
  if GetCraftDisplaySkillLine then
    local name = GetCraftDisplaySkillLine()
    if name then return name end
  end
end

local function scanModern()
  if not (C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs) then return end
  local ids = C_TradeSkillUI.GetAllRecipeIDs()
  if not ids or #ids == 0 then return end
  local out = {}
  for _, recipeID in ipairs(ids) do
    local info = C_TradeSkillUI.GetRecipeInfo and C_TradeSkillUI.GetRecipeInfo(recipeID)
    if info and info.learned then
      local data = C_TradeSkillUI.GetRecipeOutputItemData and C_TradeSkillUI.GetRecipeOutputItemData(recipeID)
      local itemID = data and data.itemID
      out[#out + 1] = itemID and ("i" .. itemID) or ("s" .. recipeID)
    end
  end
  return out
end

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
  if GetNumCrafts then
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
  if #out > 0 then return out end
end

local announced = {}
function env.scan()
  local prof = currentProfession()
  if not prof then return end
  local list = scanModern() or scanClassic()
  if not list or #list == 0 then return end
  db[prof] = list
  if announced[prof] ~= #list then
    announced[prof] = #list
    msg(("saved %d %s recipes. Click |cffffffffExport recipes|r at the top of the profession window."):format(#list, prof))
  end
end

local function exportLine()
  local parts = { "PCX1", UnitName("player") }
  local names = {}
  for prof in pairs(db) do names[#names + 1] = prof end
  table.sort(names)
  for _, prof in ipairs(names) do
    parts[#parts + 1] = prof .. ":" .. table.concat(db[prof], ",")
  end
  return table.concat(parts, "|"), names
end

local box
function env.showExport()
  env.scan()
  local line, names = exportLine()
  if #names == 0 then
    msg("open each of your profession windows once, then click Export recipes.")
    return
  end
  if not box then
    box = CreateFrame("Frame", "PrecisionCraftingWAExport", UIParent, "BackdropTemplate")
    box:SetSize(520, 150)
    box:SetPoint("CENTER")
    box:SetFrameStrata("DIALOG")
    box:SetMovable(true)
    box:EnableMouse(true)
    box:RegisterForDrag("LeftButton")
    box:SetScript("OnDragStart", box.StartMoving)
    box:SetScript("OnDragStop", box.StopMovingOrSizing)
    if box.SetBackdrop then
      box:SetBackdrop({
        bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background",
        edgeFile = "Interface\\DialogFrame\\UI-DialogBox-Border",
        tile = true, tileSize = 32, edgeSize = 32,
        insets = { left = 11, right = 12, top = 12, bottom = 11 },
      })
    end
    box.title = box:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    box.title:SetPoint("TOP", 0, -18)
    box.hint = box:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    box.hint:SetPoint("TOP", box.title, "BOTTOM", 0, -6)
    box.hint:SetText("Press Ctrl+C to copy, then paste it into Import on the site.")
    box.edit = CreateFrame("EditBox", nil, box, "InputBoxTemplate")
    box.edit:SetSize(470, 24)
    box.edit:SetPoint("TOP", box.hint, "BOTTOM", 0, -14)
    box.edit:SetAutoFocus(true)
    box.edit:SetScript("OnEscapePressed", function() box:Hide() end)
    box.edit:SetScript("OnTextChanged", function(self, user)
      if user then self:SetText(box.line); self:HighlightText() end
    end)
    local close = CreateFrame("Button", nil, box, "UIPanelButtonTemplate")
    close:SetSize(90, 22)
    close:SetPoint("BOTTOM", 0, 16)
    close:SetText(CLOSE or "Close")
    close:SetScript("OnClick", function() box:Hide() end)
    tinsert(UISpecialFrames, "PrecisionCraftingWAExport")
  end
  local label = {}
  for _, prof in ipairs(names) do label[#label + 1] = prof .. " (" .. #db[prof] .. ")" end
  box.title:SetText("Precision Crafting: " .. table.concat(label, ", "))
  box.line = line
  box:Show()
  box.edit:SetText(line)
  box.edit:SetFocus()
  box.edit:HighlightText()
end

-- "Export recipes" button. It's its own frame (not a child of the profession
-- window), so it works whatever the profession window is called on this client.
-- It shows while a profession window is open and can be dragged anywhere.
local HOSTS = { "ProfessionsFrame", "TradeSkillFrame", "CraftFrame", "ClassicProfessionsFrame", "TradeSkillMasterFrame" }
local btn, reported

local function findHost()
  for _, name in ipairs(HOSTS) do
    local f = _G[name]
    if f and f.IsShown and f:IsShown() then return f, name end
  end
end

local function placeButton()
  btn:ClearAllPoints()
  local pos = env.saved.btnPos
  if pos then
    btn:SetPoint(pos[1], UIParent, pos[2], pos[3], pos[4])
    return
  end
  local host, name = findHost()
  if host then
    btn:SetPoint("TOPLEFT", host, "TOPRIGHT", 4, -4)
  else
    btn:SetPoint("TOP", UIParent, "TOP", 0, -120)
  end
  if not reported then
    reported = true
    if host then
      msg("Export recipes button is to the right of the profession window (" .. name .. "). You can drag it.")
    else
      msg("Export recipes button is near the top of your screen. You can drag it next to the profession window.")
    end
  end
end

function env.addButtons()
  if not btn then
    btn = CreateFrame("Button", "PrecisionCraftingWAButton", UIParent, "UIPanelButtonTemplate")
    btn:SetSize(120, 24)
    btn:SetFrameStrata("HIGH")
    btn:SetText("Export recipes")
    btn:SetMovable(true)
    btn:RegisterForDrag("LeftButton")
    btn:SetScript("OnDragStart", function(self) self:StartMoving() end)
    btn:SetScript("OnDragStop", function(self)
      self:StopMovingOrSizing()
      local p, _, rp, x, y = self:GetPoint(1)
      env.saved.btnPos = { p, rp, x, y }
    end)
    btn:SetScript("OnClick", function() env.showExport() end)
    btn:Hide()
  end
  placeButton()
  btn:Show()
end

local CLOSE_EVENTS = { TRADE_SKILL_CLOSE = true, CRAFT_CLOSE = true }
local OPEN_EVENTS = { TRADE_SKILL_SHOW = true, CRAFT_SHOW = true, TRADE_SKILL_LIST_UPDATE = true, TRADE_SKILL_DATA_SOURCE_CHANGED = true, CRAFT_UPDATE = true }

function env.onEvent(event)
  if CLOSE_EVENTS[event] then
    C_Timer.After(0.2, function()
      if btn and not findHost() and not (box and box:IsShown()) then btn:Hide() end
    end)
    return
  end
  C_Timer.After(0.5, function()
    if OPEN_EVENTS[event] then env.addButtons() end
    env.scan()
  end)
end
