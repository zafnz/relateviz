# RelateViz

**A single binary launches a browser to explore and edit your relate graph database**

![RelateViz](assets/logos/banner-blue.svg)

RelateViz is an open-source, browser-based graph database explorer and editor for Relate. It provides an interactive interface for
inspecting graph data, executing Cypher queries, discovering database structure, editing graph entities, customising visualisations and
managing ontologies and schemas.

## Usage

```sh
relateviz                         # open the connection screen
relateviz mydb.rl                 # open a local database and connect to it
relateviz ./mydb/ --read-only     # open a directory database read-only
relateviz new.rl --create         # create a new local database
relateviz :memory:                # use a temporary in-memory database
relateviz http://server:7474      # prefill the connection screen with a server URL
```

RelateViz prints the address it serves on and opens it in your browser. A local database opens read-write unless you pass
`--read-only`, and is never created unless you pass `--create`. The connection screen accepts `http://`, `https://`, `bolt://` and
`neo4j://` URLs; the browser connects to that server directly, so the server must be reachable from the browser. Run
`relateviz --help` for every option.

## Important

This is the very very early stage, if you stumble across this repo somehow then take everything with a grain of salt.
