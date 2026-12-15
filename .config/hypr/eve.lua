-- EVE client cycling from the mouse side buttons (mapped by Logifast): a
-- press usually jiggles the mouse. If that lands in the ~30 ms before
-- Hyprland swaps fullscreen to the newly focused client, follow_mouse = 1
-- refocuses the old client (still fullscreen under the cursor): the new
-- one shows but stays unfocused at background FPS, and Dopamisk still
-- highlights the old one. Only refocus on hover when the cursor crosses
-- into another window. This is global, not EVE-only.
hl.config({ input = { mouse_refocus = false } })
