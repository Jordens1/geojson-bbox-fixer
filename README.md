# GeoJSON Bbox Mismatch Fixer

Standalone static site for comparing, editing and converting bounding boxes, with local single-file and batch GeoJSON checks. No dependencies, account, API, upload or telemetry.

## Run locally

Node.js 20+:

    npm start

Open http://127.0.0.1:8788/. Run npm test for the engine and build regression suites. Run npm run build to create the deployable dist/ directory. Deploy dist/ to Cloudflare Pages; a Node process is not required in production. Built CSS and JavaScript filenames contain a content hash, and the checker and guide HTML revalidate on subsequent visits. The published `_headers` file applies the local preview's CSP and other security headers, caches fingerprinted assets as immutable, and limits `noindex` to Pages-hosted preview URLs so a custom domain can be indexed.

## Boundaries

- Input supports up to 5 MiB, 200,000 positions, 500,000 total JSON arrays and objects, and 64 levels of nesting.
- Checks bbox members on GeoJSON objects. Other objects such as properties are preserved and not treated as GeoJSON.
- A difference from the **tight** calculated box is not necessarily an RFC violation. A broader declared bbox may be intentional.
- Difference explanations distinguish coordinates outside the declared bbox, broader boxes, and unusable bbox values. Wrapped antimeridian cases use neutral wording when containment is uncertain.
- The checker uses coordinate coverage for polar slices and caps. When a polygon ring leaves a declared polar cap uncertain, the checker marks the bbox unverifiable and blocks automatic repair.
- Each calculated bbox can be copied as a compact JSON array in longitude, latitude, then optional elevation order. A manual copy value appears when clipboard access fails.
- A root `FeatureCollection` or `GeometryCollection` without a declared bbox can contain separate 2D and 3D members. The tool checks each member in its own dimension. Mixed 2D/3D collections support child bbox repair only. Positions within an individual geometry use a uniform dimension.
- The tool does not repair coordinates, antimeridian crossing geometry, projection, polygon topology or general GeoJSON validity.
- Files with a recognized root EPSG:3857 declaration need re-exporting in WGS84 longitude and latitude before bbox inspection.
- Empty/null geometry with a declared bbox cannot be verified, so automatic repair is blocked.
- Input stays in the current browser tab. The original input is not overwritten; download is a new file.
- The downloaded JSON is reserialized. Exports use compact formatting when the indented result would exceed 5 MiB. Adding bbox values can push a verified download over an import limit. The result shows which limits the download exceeds. Large results show a short preview, and Copy and Download include the entire document.
- Suggested download names retain letters and numbers from the source filename, including non-ASCII names, and end in `-bbox-fixed.geojson`.
- When a keyboard user repairs a bbox or adds a root bbox, focus moves to the verified output heading if the user keeps focus on the repair action. Tab then reaches the preview, Download and Copy.
- Downloads and copies retain the original JSON number spellings in coordinates, properties, numeric IDs, and any bbox left in place. Calculated bounds use JavaScript numbers and the existing coordinate-comparison tolerance. Inspection checks polygon ring endpoints as JavaScript numbers. Before exporting a repair, the tool also checks the preserved decimal endpoint values and reports the ring path if they differ. Out-of-range longitude or latitude literals are rejected even if they round to an allowed endpoint. Numeric literals parsed as non-finite are rejected with their JSON path.

## Map and calculated bounds

For an input without a root bbox the checker displays the calculated root array whenever one is available. Copy it without modifying the file. Select **View on map** on the calculated root or any verifiable result. The in-page dialog opens with both extents in view when they differ, supports switching to either extent or the world, and can export the calculated 2D boundary. A 3D input keeps its original six-number copy action. Only its horizontal footprint appears in the dialog. Coordinates remain in memory, outside the URL and browser storage.

The [map and converter](https://bboxfixer.com/bbox-map/) accepts WGS84 rectangles. Use **Draw box** to drag or tap two corners. Drag a corner to resize the box or drag its center to move it. Drawn edges round to six decimal places. Edit west, south, east and north, swap longitudes, or undo the last drawing or edge adjustment. Drag the background to pan. On touchscreens choose **Pan map** first, so normal scrolling remains available. The focused map supports arrow keys, +, − and Home. Escape cancels a gesture. Navigation changes only the view. At widths below 1° a coordinate grid replaces the land outline. Minimum viewport width is 0.02°. The map uses local [Natural Earth public domain land outlines](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/) at 1:110m for regional context. Only built-in examples link coordinates in a URL fragment. The viewer never writes user input to a URL.

## Coordinate formats

Choose a format beside **Coordinates** or open a UTF-8 file of up to 5 MiB. The extension selects the reader for CSV, WKT and GeoJSON. Choose the format explicitly for JSON and plain text. **Export as** changes the preview, clipboard and download together. The single-file and batch map dialogs also export the calculated 2D footprint.

| Format | Accepted input and output |
| --- | --- |
| BBox | JSON array in west, south, east, north order. Also accepts a comma list or a top-level bbox property. |
| GeoJSON | Rectangle as Polygon, or MultiPolygon split at 180°. Also accepts a rectangular Feature or a standalone bbox object. Use the main checker for other geometries. |
| WKT | 2D rectangular POLYGON or a two-part MULTIPOLYGON split at 180°. |
| CSV | One data row with optional west,south,east,north or w,s,e,n header. |
| [Leaflet](https://leafletjs.com/reference.html#latlngbounds) | Southwest and northeast corners in latitude, longitude order. The eastern longitude extends past 180° for wrapped bounds. |
| [Overpass QL](https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL#Global_bounding_box_(bbox)) | Four comma-separated numbers in south, west, north, east order for the query filter. |

Polygon and Overpass outputs require positive area. Points and lines can still use BBox or CSV. Conversions change the representation of a WGS84 extent and always use two dimensions. They do not transform the coordinate reference system.

## Batch processing

Open [Batch files](https://bboxfixer.com/#batch) or select multiple files on the homepage. Choose up to 50 GeoJSON or JSON files, each up to 5 MiB and together up to 50 MiB. A local module worker checks one file at a time using the same engine as the single-file checker. Stop retains completed rows. Run again to process the full list. Clear all removes files and results from this batch. Switching modes retains the single-file input and any current batch until reload.

- Both edits are off by default. Select mismatch repair, add missing root bounds, or both. A request to add only a root is skipped when nested mismatches would also require repair.
- The CSV report describes each original input and includes computed bounds, heights when present, errors and the repaired filename for changed copies. Repaired files are validated a second time before being offered individually or as a ZIP. Unchanged and failed files are excluded from the repaired ZIP.
- Choose a format for the bounds ZIP to download a 2D extent for each eligible file. The button reports how many are included. A skipped row, an unusable root or a zero-area box in a polygon format can reduce the count. ZIP files use stored entries with unique UTF-8 names, so archives can be as large as their contents.
- **Try 3 examples** demonstrates a mismatch, a missing dateline-spanning root and a matching 3D point. All processing runs locally. No file names, coordinates or contents are placed in URLs or browser storage.

## Visual assets

The checker illustrates the four bounds of Iceland’s main island before the first result. `iceland.svg` uses the largest local island polygon from [Natural Earth 1:50m land](https://www.naturalearthdata.com/downloads/50m-physical-vectors/50m-land/) and adjusts the latitude scale for readability at 65° north. The caption link passes the full example bounds to the map. The interactive map keeps the smaller 1:110m world dataset. Both datasets are [public domain](https://www.naturalearthdata.com/about/terms-of-use/). The type styles use local system fonts. The site needs no third-party fonts, map tiles or runtime libraries.

## Search indexing

The public search entries are the [bbox calculator and checker](https://bboxfixer.com/), [bbox format guide](https://bboxfixer.com/geojson-bbox-format/) and [bbox map viewer](https://bboxfixer.com/bbox-map/). They ship as static HTML with self-referencing canonical URLs. The sitemap lists all three pages and is advertised in `robots.txt`. The top-level `404.html` gives missing paths a real 404 on Cloudflare Pages. The `www` hostname redirects to the canonical host, and Pages preview domains carry `noindex`.

Run `npm run build` followed by `npm start -- --dist` to inspect the production files locally. After deployment, use the domain’s Google Search Console property to submit `https://bboxfixer.com/sitemap.xml` and inspect the three canonical URLs.
