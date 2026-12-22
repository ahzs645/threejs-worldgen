# threejs-worldgen

Procedural worlds you can walk through or orbit: terrain, biomes, vegetation, water and settlements, rendered with
three.js. This glossary fixes the words; it says nothing about how they are built.

## Language

### Forest and cover

**Forest**:
Land where tree crowns cover at least 40% of the ground across at least half a hectare. A local measure.
_Avoid_: woods, jungle

**Woodland**:
Land with scattered trees whose crowns cover 10–40% of the ground, such as savanna, wood pasture or pinyon–juniper.
_Avoid_: open forest, sparse forest

**Stand**:
One continuous patch of forest with a single character (species mix, age, density), from 0.5 ha to about 200 ha.
_Avoid_: grove, clump, cluster, patch

**Canopy**:
The layer formed by the crowns of a stand's tallest trees.
_Avoid_: crown layer, foliage

**Understory**:
The plants beneath the canopy: shrubs, young trees, ferns and herbs.
_Avoid_: undergrowth

**Canopy cover**:
The share of the ground under tree crowns, seen from straight above, averaged over an area.
_Avoid_: forest density, tree density (those mean trees per hectare)

**Cover target**:
The canopy cover a biome averages over a few kilometres, for example 85% for temperate deciduous forest.

**Cover field**:
The seeded, terrain-following map of canopy cover over the whole world; it averages to each biome's cover target.
_Avoid_: forest mask, density map

### Openings and boundaries

**Clearing**:
An open gap inside a forest, from one fallen tree up to a few hectares, holding grass, herbs or shrubs.
_Avoid_: glade, gap

**Edge**:
The zone where a stand meets open land, a clearing or a corridor. Natural edges are irregular and graded; edges made by
people are straight and abrupt.
_Avoid_: border, margin, fringe

**Ecotone**:
A band 50–200 m wide where one forest type or biome blends into the next.
_Avoid_: transition zone

**Corridor**:
A strip cleared through forest along a road, power line or other route.
_Avoid_: cutline, right-of-way

### Altitude and water

**Treeline**:
The altitude above which trees stop growing, set by the biome's temperature.
_Avoid_: timberline

**Krummholz**:
Stunted, wind-shaped trees in the last band below the treeline.
_Avoid_: dwarf trees

**Creek**:
A natural stream smaller than a river; the smallest channel the world shows.
_Avoid_: stream, brook

**Pond**:
Small still water filling a pit where a creek ends.
_Avoid_: lake (larger), pool

**Marsh**:
Waterlogged open ground with reeds and sedge but no open water.
_Avoid_: swamp (a swamp is forested), bog (a bog is moss peat), wet patch

**Wash**:
A creek bed that carries no water, in arid and semi-arid land.
_Avoid_: arroyo, wadi, dry creek

**Riparian strip**:
A belt of trees and shrubs, 20–80 m wide, that follows a creek or river, even through open land.
_Avoid_: gallery forest, riverine strip

### Settlements and land use

**Settlement**:
A place where people live, ranked by population as city, town, village, hamlet or farmstead.
_Avoid_: site, place, urban area

**City**:
A settlement of at least 100 000 people.
_Avoid_: metropolis (a city of a million or more)

**Town**:
A settlement of 10 000 to 100 000 people.

**Village**:
A settlement of 1 000 to 10 000 people.

**Hamlet**:
A cluster of a few houses, under 1 000 people.

**Farmstead**:
A single farm: house and farm buildings standing alone in its fields.
_Avoid_: farm (the farm is the land), homestead

**Land use**:
What a piece of land is used for: urban, suburban, farmland, wilderness or water.
_Avoid_: zoning, land cover (land cover is what grows there)

**Farmland**:
Land worked for crops, pasture, orchards or groves.
_Avoid_: agricultural land, fields (a field is one parcel)

**Wilderness**:
Land nobody farms or builds on; it carries its biome's cover target.
_Avoid_: wild land, nature, unused land

**Woodlot**:
A small stand kept inside farmland, usually on steep or wet ground.
_Avoid_: copse, grove, coppice

**Market area**:
The land a settlement serves: the ground nearer to it than to any other settlement of the same rank or higher.
_Avoid_: catchment, hinterland, service area

**Farming radius**:
How far from a settlement or farmstead its land is farmed; it grows with population.
_Avoid_: hinterland, catchment (a catchment drains to a creek)

### Networks

**Network**:
The roads, railways and power lines that link settlements; one shared network covers the whole world.
_Avoid_: road graph, infrastructure

**Highway**:
A multi-lane paved road between the largest settlements.
_Avoid_: motorway, freeway

**Road**:
A two-lane paved road.
_Avoid_: street (a street is inside a settlement)

**Track**:
An unpaved dirt or gravel road between small settlements and farms.
_Avoid_: trail, path, rail track (railways are **rail**)

**Rail**:
A railway line.
_Avoid_: track, railroad

**Power line**:
An overhead transmission line on pylons, running in straight spans across country.
_Avoid_: power cable, wire

**Verge**:
The mown strip of grass between a road's edge and its corridor's edge.
_Avoid_: shoulder (a shoulder is paved or gravel), roadside

**Culvert**:
A pipe that carries a creek under a road or railway embankment.
_Avoid_: tunnel, drain

**Ford**:
A place where a track crosses a creek through the water, over a shallow gravel bed.
_Avoid_: crossing, wade

**Crossing**:
Where a road, highway, rail or track meets a creek, and what carries it over: a ford (small creek, track), a culvert
(small creek, everything else) or a bridge (large creek, anything). Power lines span creeks and have none.
_Avoid_: ford (for the general case), junction

### Flora

**Niche**:
A kind of place where certain plants grow: forest floor, understory, edge, clearing, riparian strip, or dry and high
ground.
_Avoid_: habitat, zone, layer

**Forest floor**:
The ground beneath a forest's understory: litter, moss, deadfall and low herbs.
_Avoid_: ground cover, undergrowth

**Litter**:
Fallen leaves or needles lying on the forest floor; needle litter is called duff.
_Avoid_: debris, mulch

**Deadfall**:
Fallen dead trunks and large branches lying on the forest floor.
_Avoid_: logs, windfall, debris

**Sapling**:
A young tree, shorter than about 4 m, of a canopy species.
_Avoid_: seedling (smaller still), young tree

**Hedgerow**:
A planted line of shrubs and small trees marking a field boundary.
_Avoid_: hedge, windbreak

