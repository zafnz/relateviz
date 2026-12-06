CREATE (a:Component:Featured {key:'a', name:'Alpha', rank:1, active:true}),
       (b:Component {key:'b', name:'Beta', rank:2}),
       (c:Location {key:'c', name:'Gamma'}),
       (d:Location {key:'d', name:'Delta'}),
       (e:Component {key:'e', name:'Epsilon'}),
       (f {key:'f', name:'Unlabelled'}),
       (a)-[:CONNECTS_TO {channel:'primary', weight:1.5}]->(b),
       (a)-[:CONNECTS_TO {channel:'secondary', weight:2.5}]->(b),
       (b)-[:CONNECTS_TO {channel:'reverse'}]->(a),
       (a)-[:CONNECTS_TO {channel:'loop'}]->(a),
       (b)-[:LOCATED_AT {mode:'permanent'}]->(c),
       (d)-[:LINKED_TO]->(e);

CREATE CONSTRAINT phase0_component_key
FOR (n:Component) REQUIRE n.key IS UNIQUE;

CREATE INDEX phase0_location_name
FOR (n:Location) ON (n.name);
