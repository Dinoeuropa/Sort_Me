# Sort Me

A visualiser with a home page and two tools, published like any other site. Sorting watches a program run against the comparison lower bound ⌈log₂(n!)⌉. Fractals watches an escape-time set, a curve, a gasket, or an iterated function system resolve under a coloring you pick.

Every generated array is a permutation of **1, 2, 3, …, n**. Length stops at **250**, so a finished chart always rises by 1 from one position to the next. Compare runs two to four programs on that same array. Changing the length or a preset rebuilds the array and keeps the comparison running.

No page calls an API, loads a remote font, or sends the picture anywhere. KaTeX stays in this repository. The public addresses are `/` for home, `/sorting` for sorting, and `/fractals` for fractals. A visit to `/home.html`, `/sorting.html`, `/index.html`, or `/fractals.html` redirects to those paths, so the address bar does not end in `.html`. The sorting document is `sorting.html`. A file named `index.html` would be served for `/` before the home rewrite, so that name is not used.

## Run

```bash
npm start
```

The server listens on every interface and prints its address. Home is `/`. Sorting is `/sorting`. Fractals are `/fractals`. The links at the top of a tool page switch between home, sorting, and fractals.

## Home

`/` opens on a full-frame screensaver and a short panel: Sorting and Fractals. The picture is pre-recorded 4K film, played back to back. Nothing on the home page draws a frame. Three sorting films come first: quicksort as bars, mergesort as a slope, and heapsort as a radial chart, in the same ink as the sorting page. Then three fractal zooms, each on screen for half as long: Mandelbrot settles on the crown of the top bulb, the Julia film on a junction of the rabbit, and the burning ship on the fire along its rim. Mandelbrot and Julia use the classic brass coloring. The ship uses heat. An eased crossfade joins every film to the next, sort to sort and fractal to fractal, and the last zoom back to quicksort. The blend starts while the previous film is still on its last frames, so one picture moves into the next without a hold. The panel uses the same ink as the rest of the site, so the title stays readable over every frame. When the system asks for reduced motion, the page holds the opening quicksort frame instead of playing. `scripts/record-zooms.mjs` and `scripts/record-sorts.mjs` are the offline recorders that write `media/`.

`vercel.json` hosts the same files. Clean URLs drop the `.html` suffix, and the response headers match the page policy.

## Sorting

Sorting programs: bubble, selection, insertion, gnome, shell, merge, timsort, quick, introsort, std::sort, std::stable_sort, heap, bitonic, cocktail, comb, counting, radix LSD, radix MSD, and bogo. std::sort and std::stable_sort follow the GCC routines: introsort with a final insertion pass, and a stable merge of chunks of 7. Their big-O formulas are set in LaTeX with a copy of KaTeX kept in this repository. Bogo sort shuffles until the list is ordered, so a long list may never finish.

Visualization programs: bars, dots, heat strip, scatter, radial, slope, and color wheel. The heat strip keeps a value color after a cell is placed, so counting sort and the radix sorts finish as a cyan-to-red gradient instead of a solid bar. The color wheel lays those hues around a circle.

Press Compare beside Sort on the chart, or the Compare button in the side panel. Choose two to four programs in that panel, then press Sort Me to run them. Back returns to the chart. The side panel keeps a Compare button, so a later comparison can be opened from there. After the first run, Compare also stays at the corner of the chart. Resume appears only after Pause. Each lane keeps its own status, counts, and lower-bound meter. Each status card shrinks as more programs are compared: the card, the type, and the meter get smaller together so the chart keeps the room. A fifth box stays disabled until you clear one.

Radial and color wheel comparisons split two programs across the canvas and use quarters for three or four. The other views stay in rows. On a narrow screen the settings sit above the chart. Sort and Resume scroll the chart into view and open a small speed and pause rail beside it.

Pressing Sort on a list that is already in order plays a shuffle, then runs the sort. That replaces a separate reset.

Sound is off until you press Sound. Each compare, swap, or write plays a short sine tone whose pitch follows the value, in the manner of the sorting videos on YouTube. Press Sound again to switch it off. A finished run plays a short rising sweep.

Counting sort, radix LSD, and radix MSD do not compare elements, so the lower-bound meter does not apply to them.

## Fractals

Fractals: Mandelbrot, Julia, burning ship, Newton, Koch snowflake, dragon curve, Sierpinski gasket, Hilbert curve, Barnsley fern, Gosper curve, Lévy C curve, and fractal tree. Their formulas are set in LaTeX with the same local KaTeX copy.

Colorings: classic, heat, ocean, ink, and color wheel. Heat uses the cyan-to-red ramp from the sorting heat strip.

Each fractal has at least three presets. Koch also carries the Cesàro sweep, the Cesàro island, the Minkowski coastline, and the square Koch curve. The dragon carries the terdragon, the gasket the arrowhead, and the Hilbert curve the Peano curve. The fractal tree splits as a binary tree, a ternary tree, a windswept tree, or an H-tree. Iterations, depth, or point count is the depth slider, and it stops at a cap small enough to draw in the page. Choosing a fractal, a preset, or a depth waits until you press Draw. Press Draw and the picture is produced in the order of its definition. An escape-time set appears by iteration: early escapes first, the interior last. Koch and Sierpinski run generation by generation, each one replacing the last. A dragon, Hilbert, Moore, Gosper, Lévy, or tree is drawn along its path. The fern is the chaos game, one random map after another. Even full speed takes more than one frame. Draw on a finished picture plays it again. Resume appears only after Pause. Step advances a short piece of that drawing. Sound is off until you press Sound. The pitch follows the part being drawn, and a finished picture plays a short rising sweep. After the picture is drawn, drag with a mouse or a finger to move it and pinch to zoom. Scrolling eases the view, and the next level fades in as the magnification crosses that fractal's scale factor. A finished Mandelbrot, Julia, burning ship, or Newton picture follows the cursor and shows a reactive badge at the top right.

### Live fractal zoom

After **Draw**, use **Autopilot** on Mandelbrot, Julia, Burning Ship or Newton. Choose **Fullscreen** for a viewport-sized image. Pause to refine the current view; **Resume zoom** continues from there. Use **Reset** to return to the starting view. **Pin** keeps the selected point instead of the default target. Some points lead into a uniform region: the camera doesn't search for a more interesting point or loop back to the beginning.

**Zoom in speed** sets a constant time per doubling. At the default 50, magnification doubles about every 2.32 seconds. Changes apply immediately. Paused and hidden time doesn't count. A late frame doesn't slow the camera. The live view is separate from the prerecorded films.

The panel renders at least 1,080 rows internally during playback. Workers render ahead, using WebGL2 when available and CPU sampling otherwise. At extreme depths they refine the target using fixed-point arithmetic or use the exact input coordinates of a pin. When the manual renderer can no longer represent the view, pause, resume and reset remain available, but dragging, manual zoom and changing the pin do not.

The camera has no preset endpoint, but available memory, computation and numeric representation still matter. **Reduced detail** means the current image doesn't supply a sample for every output pixel. If an off-center target moves outside the available image, the display can hold until new work arrives. If the next image can't be produced, **Retry zoom** tries to continue at the held depth.

See the [measurement report](docs/continuous-zoom-results.md) for tested limits and outstanding performance checks.

On a narrow screen the settings sit above the chart. Sort and Resume scroll the chart into view and open a small speed and pause rail beside it.

## Checks

```bash
npm test
```
