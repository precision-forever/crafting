function(event)
  if aura_env.onEvent and event ~= "OPTIONS" then aura_env.onEvent(event) end
  return false
end
