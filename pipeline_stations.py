"""Shared station list for the pipeline scripts.

Loads stations.json and drops the docks the web app leaves off the map, so no
origin or destination file is ever generated for them:

  - stations listed in excluded_stations.json (Governors Island), and
  - New Jersey docks: west of the Hudson and north of Bay Ridge, the same rule
    as `inNewJersey` in app/scripts/build-data.mjs.

The result matches the dock set in app/public/stations.geojson.
"""
import json

STATIONS = "stations.json"
EXCLUDED = "excluded_stations.json"


def in_new_jersey(lon, lat):
    return lon < -74.021 and lat > 40.68


def load_stations(path=STATIONS):
    """Return the GBFS station dicts (station_id, name, lat, lon, ...) to build."""
    with open(path) as f:
        stations = json.load(f)["data"]["stations"]
    with open(EXCLUDED) as f:
        excluded = set(json.load(f)["stations"])
    return [s for s in stations
            if s["station_id"] not in excluded
            and not in_new_jersey(s["lon"], s["lat"])]
