# Changelog

## 0.8.79

- The object builder starts on Node 24 when run under node --test (Node's own defaults in execArgv are no longer passed to the build thread)

## 0.8.78

- Blueprint objects build again on a computer whose Node is started with --input-type (e.g. in NODE_OPTIONS): they were all red boxes

## 0.8.77

- Rugs are no longer drawn in the 2D plans of the viewer and the card

## 0.8.76

- 3D: curved models (such as sofas made in Blender) no longer show shadow stripes

## 0.8.75

- The ground floor shows its stairs again: the stair up and the opening down to the basement were missing on the floor with the yard

## 0.8.74

- 3D: the photo under the plan no longer shows on top of the floors

## 0.8.73

- Devices in 3D and in the card: markers, camera views, Bluetooth and Wi-Fi coverage; the card's devices: and wifi_band options; smoke alarms always shown

## 0.8.72

- Review clean-ups: house blueprints with a part that has no group, a move beyond 5000 mm or a fractional count are refused with the reason; a broken house file names itself; small fixes in the Settings page and the Editor

## 0.8.71

- Photo under the plan in 3D: under the lowest floor shown, and on the yard's ground in the Yard view; the switch and slider work in 3D too; the card shows it in 3D with underlay: true

## 0.8.70

- Devices on the plan: a smoke alarm pulses red (shown even with its layer off, as is an offline camera), rooms show their temperature and humidity, speakers show when they play

## 0.8.69

- 3D: no more flicker along the edges of a stair opening that lies against walls

## 0.8.68

- Plantern answers only from your own network and only by its own addresses (IP, its name, .local, the add-on's ingress), so a web page cannot reach it under another name

## 0.8.67

- Faster loads: unchanged files are not downloaded again and text is compressed. A click only switches lights, switches, fans and input booleans, in the card too. Changing a Home Assistant address needs the token typed again

## 0.8.66

- Windows can have glazing bars (panes across and up), and doors a window in the leaf (half or full height), in 3D and the plan; set in the Editor's opening panel

## 0.8.65

- Safer storage and publishing: settling a git conflict keeps a backup and needs a real conflict; two saves at once are both kept; houses on an offline storage stay on the dashboard; a deleted photo is removed from the dashboard copy; a stuck model build no longer blocks the others

## 0.8.64

- Viewer: the clean look is now the Simple button beside the views

## 0.8.63

- Clean plan: quieter camera coverage (dotted outline, faint fill), no roof outlines

## 0.8.62

- Clean plan: lamps drawn as lightbulbs, as in the bird's-eye view

## 0.8.61

- Bird's-eye: icons sized to the screen (smaller on a phone, still easy to tap), lamps drawn as lightbulbs

## 0.8.60

- Bird's-eye: straight down by default; big finger-sized lamp, strip and switch icons

## 0.8.59

- Bird's-eye view: one floor from above at a tilt (view: birdseye, angle:), clean with style: clean

## 0.8.58

- The clean plan for a wall display: style: clean in the card (and its editor), Clean in the viewer's 2D panel; lit rooms filled with a golden light, schematic lamps, a tap in a room switches its lamp or lists its lamps

## 0.8.57

- A tap on an LED strip in the 2D plan switches it on or off (it did nothing before).

## 0.8.56

- First look at the clean 2D plan for a wall display: add ?look=clean to the viewer's address (lit rooms washed in their light, dim furniture outlines, grey walls).

## 0.8.55

- Devices: click a device on the plan for its state and values (a camera shows its still image), offline devices are ringed red; the Editor links access points and sensors to more Home Assistant sensors (clients, battery, temperature, humidity).

## 0.8.54

- The card's floor switch has the Yard view (2D and 3D, as in the viewer); yard: false in the card's YAML leaves it out, level: yard opens on it.

## 0.8.53

- The house's walls meet its roof and stay under it; no chimney on a floor's own view (decision 321)

## 0.8.52

- Doors in the plan and Editor: jambs and a leaf with thickness, where the door sits across the wall (decision 320)

## 0.8.51

- Doors without a sensor can be set to be shown closed (Editor: Without a sensor) (decision 319)

## 0.8.50

- Roofs only in the Yard view; no plate over a greenhouse or sauna; the pergola's post no longer in the ground floor's view; no ground through decks and porches; yard areas can be flat (decision 318)

## 0.8.49

- Cameras in outdoor rooms (under a balcony, a porch) can be placed high

## 0.8.48

- The pyramid roof no longer draws four arrows across the upper floor

## 0.8.47

- A grey 30 x 30 cm concrete tile material

## 0.8.46

- Fix: a saved Home Assistant token is no longer lost when a storage is added, changed or removed; security fixes from a code review (inputs to git, files outside a house, text from house files); the card no longer slows down over time on a slideshow

## 0.8.45

- Fix: the floor dropdown no longer scrolls sideways after choosing the yard

## 0.8.44

- Fix: the floor switch no longer disappears in the 3D Yard view

## 0.8.43

- The yard can be named and has its own entry in the Editor; bushes get a proper shape and can be small

## 0.8.42

- The ground floor shows the house; the Yard view shows the whole house with its roof; hipped and pyramid roofs

## 0.8.41

- Fix: saving no longer doubles a facade wall's room links

## 0.8.40

- 3D view: opening it, switching floor and coming back to the tab no longer freeze the browser while shaders compile

## 0.8.39

- Map import can move a file that sits off; the yard remembers the shift

## 0.8.38

- Underlays can carry their own fit tolerance

## 0.8.37

- Map import: robot mower safety zones and planned paths

## 0.8.36

- Fetch ground heights from Lantmäteriet in the Editor's Yard section

## 0.8.35

- A Yard view in the floor switch; the ground floor shows the yard faintly

## 0.8.34

- Drag the corners of yard areas, lines and the outline in the Editor

## 0.8.33

- Outdoor floors above the ground get sides down to it (decks, raised parts, the förstubro)

## 0.8.32

- Import a GeoJSON map file (e.g. a robot mower's map) into the yard

## 0.8.31

- The yard's ground follows Lantmäteriet's 1 m ground model between and beyond the measured points

## 0.8.30

- Outdoor solids may start below the floor slab, for steps down to the ground

## 0.8.29

- Granite-grey paving and gravel materials; yard areas drawn as layers in 3D; darker asphalt

## 0.8.28

- Stone materials for the yard: red-mix paving, grey wall blocks and grey cobbles, on areas and walls

## 0.8.27

- Flowers in flower beds: flowers, low plants or bare soil

## 0.8.26

- Bushes, picket fences and raised beds (pallkrage) in the yard; flower beds and ponds

## 0.8.25

- Trees, a Daylight button in 3D, and a smooth edge on the yard's ground

## 0.8.24

- The yard's ground in 3D from measured heights, with the lawn, paving and walls on it

## 0.8.23

- Glass walls, textured floors and posts (materials), roofs that meet cut each other

## 0.8.22

- Raised decks and outbuildings sit on a slab, not a tall block

## 0.8.21

- Outbuildings above or below the house floor validate cleanly (windows, wall heights)

## 0.8.20

- Outbuildings lower than the house floor are drawn correctly in 3D

## 0.8.19

- Outdoor posts can be taller than the house's ceiling without a warning

## 0.8.18

- Roofs in parts: an L roof falling to both outer sides

## 0.8.17

- Roofs can have their own outline (an L) and a cover: solid, translucent or glass

## 0.8.16

- Outdoor rooms over the drone photo or the yard are see-through in the plan

## 0.8.15

- Roofs over rooms (pergola, deck, carport): flat, single slope or gable

## 0.8.14

- The yard: surfaces, fences and retaining walls around the house, drawn on the ground floor and in the Editor's Yard section

## 0.8.13

- Wi-Fi coverage: an estimate of each access point's reach, through walls and floors, on the Wi-Fi layer

## 0.8.12

- Camera view cones are no longer cut off by an open door's leaf next to the camera

## 0.8.11

- Devices: cameras, access points and other devices in the Editor and on layers in the plan, with camera view cones

## 0.8.10

- Photo under the plan: drag, turn and scale it into place first, then click points on the photo in the plan

## 0.8.9

- Photo or drawing under the plan: upload and fit it by points in the Editor, show it in the viewer and the card (underlay: true)

## 0.8.8

- HA link recovers without a reload; lamp shades glow when on; no dark patches above open doors

## 0.8.7

- Library: a globe lamp (klotlampa), on a wall or in the ceiling

## 0.8.6

- Library: bookshelves and storage shelving up to 600 mm deep

## 0.8.5

- Library: a linear LED ceiling light (batten or panel), flush or hanging

## 0.8.4

- Library: wall shelves can be as shallow as 80 mm

## 0.8.3

- Library: a sofa's corner leg back can stop short of the leg's end, and a chaise can have a back along part of its outer side

## 0.8.2

- Library: sofas can be up to 4200 mm wide, for long corner and U sofas

## 0.8.1

- Wardrobes and built-in closets can be up to 1000 mm deep; the furnish tool knows chimneys and pillars

## 0.8.0

- A floor switch on the plan (buttons, or a dropdown on small screens) in the viewer and the card; the 3D view opens in perspective

## 0.7.2

- Library: sofas can be shallower (from 600 mm deep overall) and coffee tables larger and taller

## 0.7.1

- Home Assistant: the add-on's connection no longer stays on connecting (it retries after 20 s and the log says why); objects are built on their own thread, so building them never holds up the plan or the lights

## 0.7.0

- Kitchens: the sink has a mixer tap and a drainer; a worktop in one piece over a run of cabinets, with the sink and a built-in hob set into it; sink cabinets; an appliance housing with a built-in oven (and microwave) in its niches

## 0.6.15

- Library work list: gaps seen in the BBV28 Kök and Matrum

## 0.6.14

- 3D: a light inside an object gets its shadow first, so the object's solid walls stop it

## 0.6.13

- New library model: display cabinet (vitrinskåp), straight or corner with broken-off ends

## 0.6.12

- Lovelace card reloads when the house changes (same floor and view); phone viewer: the controls fold away so the plan fills the screen

## 0.6.11

- Publish: no automatic gc in the install-repo push

## 0.6.10

- 3D light: modes and range with the sun at the house (viewer and Lovelace card), Revert beside the dropdown and shadows slider, light range handles no longer stick

## 0.6.9

- Lamps in windows no longer blow out the frame beside them, and a lamp can have a rating in lumens; door and other binary sensors show Open/Closed or On/Off (locks Locked/Unlocked) instead of a switch; a pendant can hang from the ceiling so a longer drop moves the bottom down; the wood stove's flue has a length and a rear outlet on every variant; tidier 3D panel

## 0.6.8

- The Lovelace card: ticking every floor shows the floor picker, the same as ticking none. The 3D view follows the floors you ticked, and the floor pills keep their height. The stack menu is hidden when one or several floors are ticked.

## 0.6.7

- A light on an object now stands at the height you set (it used to hang near the ceiling), a bookshelf's inner shelves can have a material of their own (glass shelves in a wooden frame), glass no longer casts shadows in the 3D view, and LED strips no longer light through walls.

## 0.6.6

- Bookshelves take a height and optional feet (the shelf spacing follows from the height), objects can carry a light of their own (+ Light in the object panel), Alt now pulls an object off its wall at once while dragging, and beds get pillows.

## 0.6.5

- A tall vertical LED strip on a short wall is no longer refused: its length is its height, not a run along the wall (for example the strips beside a shelf opening).

## 0.6.4

- Closes the library gaps found while furnishing BBV28: a radiator cover, a hook rack, a floor lamp with several shades, a round wood stove (braskamin) and a pouf. The wood stove, side table and stool take larger sizes, and a waste bin, shower fittings and a rounded corner shower arrived earlier in 0.6.3. Houses that use the new models or sizes show them correctly after this update.

## 0.6.3

- A waste bin for the object library, shower fittings and a rounded corner shower, and wall objects on the left face of a wall now stand with their back on the wall (towel rails were the wrong way round). The pedal bin's pedal reaches out from the front.

## 0.6.2

- Rooms with corners other than 90° join cleanly: walls a little off parallel carry on as one wall, and corners where three rooms meet no longer poke into the next wall, so no more overlap warnings there (issue #28).
- Separate walls: a wall shared by two rooms can be made one wall per room (Separate walls in the wall panel), and shared again with one click. A door in it keeps a matching passage through the other wall.
- Exact corners: mark a corner whose angle you are sure of (Exact ° in the room's measurements) and the other corners and lengths take the closing gap, instead of every corner moving a little.
- Fixes: things on a wall that merges away move to the right wall, and a wall a few degrees off no longer loses its body at a junction.

## 0.6.1

- 3D preview: Updating… and other messages now sit over the bottom-left of the view, so the view no longer jumps.

## 0.6.0

- Editor 3D preview: see the thing you edit in 3D, in its room, before Apply. Colours, fabrics, options, windows, walls and materials show as you type; try lights on and off by day or night; the plan previews solids, materials and new things too.

## 0.5.13

- The Editor previews a form's changes on the plan before they are applied. A new model of a desk with its equipment, and a standard lamp icon. Still to measure items can be confirmed one at a time from the list. Blueprint values that do not apply to a variant are cleared on save, not reported as warnings.

## 0.5.12

- The add-on's commits are linked to your GitHub account (the publisher uses your noreply address).

## 0.5.11

- Still to measure: each item can be confirmed as measured, one at a time, from its row in the list. Padlock and door-lock fixes; blueprint values that do not apply to a variant are cleared on save, not reported as warnings.

## 0.5.10

- The open padlock on a door's lock is drawn as an open shackle, turned out of the housing as on a real padlock, in 3D and in the plan. The plan's padlock is drawn in the middle of the door.

## 0.5.9

- Doors: a lock from Home Assistant shows as a padlock in the plan and in 3D (green closed, red open). An open door shows its open or closed state as an outline. The exploded view moves the floors further sideways. Validation messages show the name of the thing beside its id. A lamp of a lit object is no longer reported as outside a room.

## 0.5.8

- Door lock padlocks on doors; window lamp light and lamp self-shadow fixes; card header dropdown; the add-on's Home Assistant connection can be named on its configuration page so houses made on a PC work unchanged, houses with a missing connection use the add-on's own, and the Settings page names its server and can rename connections

## 0.5.7

- the card shows library objects

## 0.5.6

- Stair winders: a moved pivot, an error for an empty wedge and a warning for very uneven treads

## 0.5.5

- **Faster Editor.** Applying a change, undoing, storing a drag, typing in a room and the overlap check are several times faster on a big house; the room names are kept instead of worked out on every draw; a pan only moves the view; a room or corner drag draws only that room; opening an editor draws the plan once; the Editor makes one request for all library objects instead of one each and no longer loads the 3D library or the model files.
- **Nicer dropdowns.** Every list is drawn like the page menu with icons, colour swatches for materials, grouped lists (also by room for corners) and a state dot for Home Assistant entities; the object type picker is grouped by kind.
- **Library:** a Miscellaneous group with a cat tree and a chest; all models can have their size typed in the Editor.
- **Lamps:** an unbound lamp can be clicked on and off as a preview in the colour and brightness set on it; a lamp deep in a window keeps its light on the room side of the window; lamp objects are clicked in 3D by their model.
- Internal: the Editor's code is split into modules, tests no longer wait for clocks.

## 0.5.4

- **Nicer dropdowns.** Every list is drawn like the page menu, with icons, colour swatches for materials, grouped lists and a state dot for Home Assistant entities. The phone pages use it for short choices (how a window or door opens) and keep the phone's own wheel for long lists.
- **Object library complete:** 14 more models (kitchen island, bathtub, towel rail, radiator, tile stove, wood stove, heat pump, rug, water heater, workbench, sauna heater, sideboard, hallway unit, tv), grouped by kind with icons in the object picker; the shower's glass and tray take the right materials; the older models can have their size typed in the Editor.
- **Lamp objects:** a lamp object is clicked in 3D on the object, has a faint ball round its light that is easy to hit, and its light shows in the 3D view as soon as the server has built the model. The 2D plan draws lamps as light bulbs.
- Fix: a lamp object in a window is drawn at the window's height in 3D, and the Editor no longer asks to apply unchanged values after Check the build.

## 0.5.3

- **Lamps are objects.** A table lamp, floor lamp, wall sconce or ceiling light from the library is one object that gives its own light: link it to a Home Assistant light in its panel. The light shows in the viewer and in the card.
- **Objects in windows.** A lamp or planter can stand on a window sill or hang from its head, placed from the opening's Add menu, the object's Placed choice or the Objects page. It follows its window; windows also get an inner sill and openings and objects can be shifted.
- **More library models:** appliance, sink, toilet, vanity, shower, mirror and tv; chandelier shades have a fixed size.
- Fix: the Editor no longer asks to apply unchanged values after Check the build, and a lamp object in a window is drawn at the window's height in 3D.
- Fix: the release checks no longer depend on timing, and a release is made with one command (the version lives in package.json alone). 0.5.2 was tagged without its version bump and was never published; this release replaces it.

## 0.5.1

- Fix: the release checks now wait for the git storage sync state to settle (a test sampled it too early on a busy machine). No change to the add-on itself.

## 0.5.0

- **Door sensors.** A door can be linked to a Home Assistant door sensor (`binary_sensor`). The viewer and the card draw an open door with its leaf swung out, and light passes an open door. A door with no sensor is shown open.
- **Faster first 3D view.** The 3D view draws once per change instead of once per lamp. A house with many lamps no longer freezes on the first open.
- **Lamp light stops at walls.** The 3D view masks each lamp's light at the walls its plan visibility hides, and the shadows go first to the lamps that would leak. A lamp's light reaches its radius, as the plan's glow does. The first switch of a lamp no longer stalls.
- **Card.** On a light dashboard the card's plan goes light. A *This floor / Below too / All floors* switch in 3D, arrows and swipes between floors, and a `shadows` option.
- **Plan on a touch screen.** Two fingers pinch to zoom and pan the 2D plan.
- **Stair handrails** can be round, on poles or on the wall.
- **Object library:** more models (sideboard, hallway unit, wall shelf, planter, chest of drawers, wardrobe, bookshelf).

## 0.4.3

- Fix: 0.4.1 still did not start. The library route's checks (in `object-designs/tools/`) were not picked up by the add-on snapshot, because the snapshot scan did not reach that folder. They are included now, and a test checks what the snapshot really takes.

## 0.4.1

- Fix: 0.4.0 did not start: the library files of the server (`tools/library/` and the shared checks) were missing from the add-on. They are included now, and a test checks that every file the server loads is in the add-on.

## 0.4.0

- **Colour bar on material choices.** Each material choice shows a wide bar in the colour that applies, with its name: the default, the whole object's material for a part, or the choice made. Part bars follow the whole object.
- **Object size checked against the model.** A blueprint object in the Editor shows the size its build has. A different size says why, and *Use the built size* or *Check the build* fixes or re-checks it. The Save list no longer warns about it.
- **Cut one of two overlapping walls.** The overlap warning offers *Cut one of them…*, which trims a hand-drawn wall to the face of the other. A cut that would lose something is refused with the reason.
- **Overlaps of room-bound walls fixed at the source.** Wall generation and joining no longer create the overlaps that two room-bound walls used to get.
- **Renaming a lamp moves its Home Assistant link.** The link in location.json follows the new id, in the same undo step and save.
- **Object library tools.** Library models are checked in a browser page, previewed (with a variant selector), compared with their schema and saved into the library from there.

## 0.3.0

- **Add menu in the Editor.** One *Add ▾* replaces the rows of buttons: in the house view (room, wall, stairs, solid, ceiling lamp, a box, and every blueprint of the library and your house), and in the wall, room and opening panels (door, window, passage, switch, lamps, LED strip, objects on that wall). An entry that cannot be used says why. *Import* is gone: the phone saves rooms into the house itself.
- **Place and change blueprints in the Editor.** Pick a blueprint from the Add menu and it stands in the middle of the selected room (or on the selected wall) with its default options. The object panel has the options form: change the shape, sizes and materials of each part there; the object is built again and takes the new size. Undo works as for anything else in the Editor.
- **Type a size, change the option.** On a blueprint object, typing a width, depth or height changes the option that sets it (a round table is as long as it is wide); values outside the option's range are refused with the range. Plantern checks the size of an object against a fresh build, with *Check the build*.
- **Copies keep the whole object.** *Duplicate* and *Copy from…* used to turn a blueprint object into a plain box. They now keep its blueprint, options and part materials, and *Copy from…* only offers objects it can copy.
- **Colours of objects.** An object made from a model or blueprint has no colour box; in the plan its footprint is the colour of its main part (the top of a table).
- **Fix:** renaming a lamp or switch in the Editor now moves its Home Assistant link in `location.json` too.
- **Old example model removed.** The shared example table in `assets/` is gone; the demo has the dining table blueprint.
- The same menu component and icons are used by the page menu.

## 0.2.0

- **Objects made from blueprints.** An object can now be a parametric model (a dining table in five shapes, for example) with its own sizes and materials. Open the Objects page from the page menu, pick a blueprint, set its options and *Place in house*; change the options of a placed object later as one undo step.
- **Blueprints of your own.** A house can keep its own blueprints in its `blueprints/` folder, as JSON, with no code. Plantern checks each one and says why it refuses one.
- **Built on the server, cached.** Plantern's server builds each object's 3D file and keeps it in its settings folder. *Clear cache* on the Storage page empties it; `glbCacheLimitMB` in `settings.json` limits its size.
- **Works without the server.** A browser keeps the 3D file of each placed object, so an object still shows when Plantern's server is off. An object with no file on hand shows as a marked box.
- **Page menu.** The pages are chosen from one menu at the top instead of a row of tabs, so new pages fit.
- **Resizable sidebar.** Drag the bar on the left of the sidebar on the Plan and Editor pages; the width is remembered.
- **Object catalog.** Errors show next to the field that has them, every number has a slider, and the preview is quicker.
- **Demo house.** The example table in the demo is now the dining table blueprint.

## 0.1.9

- Added stub for material library tool.

## 0.1.8

- The Editor has a *Place the house* section: where the house is (a position typed or pasted in any form, including a link from a maps app), which way plan north points (typed, or worked out from a wall and a compass bearing), and the height of the ground floor above sea level. It replaces *House orientation*.

## 0.1.7

- 0.1.6 (card messages as toasts) never reached Home Assistant because the release's test run failed on a timing problem; it is in this release.
- Fix: the sync state of a git storage could be left on "ok" instead of "pushed" when two refreshes overlapped.

## 0.1.6

- Messages and errors in the dashboard card are toasts floating over the plan (and fade out), so the plan no longer jumps when one appears.

## 0.1.5

- Fix: the card's version now also changes when only the way its files are published changes. 0.1.4 kept the same version as 0.1.3, so browsers kept running the old cached card and it stayed missing.

## 0.1.4

- Fix: after an update the dashboard card could fail with "Custom element doesn't exist: plantern-card", because the browser mixed the new card with old cached files. Every file of the card now carries the card's version.

## 0.1.3

- The dashboard card has a 2D / 3D switch, a background choice (dark, card colour, transparent) and fills the space the dashboard gives it.
- Floors in the card are pills instead of a dropdown. Choose which floors the card shows: one, several together, or a slideshow (seconds per floor).

## 0.1.2

- The add-on log now starts every line with a date and time.

## 0.1.1

- Fix: the dashboard card is now published to the right folder (/homeassistant/www/plantern in current Home Assistant), so it shows up under Add card.

## 0.1.0

- First release.
- The Plantern editor, wizard and viewer in the Home Assistant sidebar (ingress), no setup needed.
- Uses the add-on's own connection to Home Assistant for live lamps and switches.
- Houses are kept in a git repository, a network share or a folder, connected on the Storage page.
- A dashboard card (Add card, Plantern): the house plan with live lights, published to /config/www/plantern.
