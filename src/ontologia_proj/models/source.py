import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import cast

from rdflib import OWL, RDF, RDFS, XSD, BNode, Graph, Literal, Node, URIRef

SPARQL_SERVICE_RE = re.compile(r"\bSERVICE\b", re.IGNORECASE)


def normalize(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).lower()


class RDFSource:
    path: Path
    graph: Graph
    parent_map: dict
    main_ns = "http://example.org/univerzita#"

    def __init__(self, path: str, format: str = "xml") -> None:
        filepath = Path(path)
        if not (filepath.exists() and filepath.is_file()):
            raise ValueError("File doesnt exist")
        self.path = filepath
        self.graph = Graph(store="Memory").parse(self.path, format=format)

        self.parent_map = self.subclass_of()

    def __len__(self):
        return len(self.graph)

    def get_classes(self) -> set[URIRef]:
        objects = set()
        for s, p, o in self.graph.triples((None,  RDF.type, None)):
            if str(o).startswith(self.main_ns):
                objects.add(o)
        return objects

    def subclass_of(self) -> dict[URIRef, URIRef]:
        parents = {}
        for s, p, o in self.graph.triples((None, RDFS.subClassOf, None)):
            if isinstance(o, URIRef):
                parents[s] = o
        return parents
    
    def sparql_prefixes(self) -> dict[str, str]:
        return {
            "ex": self.main_ns,
            "rdf": str(RDF),
            "rdfs": str(RDFS),
            "owl": str(OWL),
            "xsd": str(XSD),
        }

    def term_json(self, term: Node | None) -> dict | None:
        if term is None:
            return None
        if isinstance(term, URIRef):
            out = {"type": "uri", "value": str(term)}
            if str(term).startswith(self.main_ns):
                out["id"] = str(term)[len(self.main_ns):]
            return out
        if isinstance(term, Literal):
            out = {"type": "literal", "value": str(term)}
            if term.datatype:
                out["datatype"] = str(term.datatype)
            if term.language:
                out["lang"] = term.language
            return out
        return {"type": "bnode", "value": str(term)}

    def sparql(self, query: str, limit: int = 2000) -> dict:
        """Runs a read-only SPARQL query against the loaded graph.

        Returns:
            {"type": "select", "vars": [...], "rows": [[term|None, ...]], "truncated": bool}
            {"type": "ask", "boolean": bool}
            for CONSTRUCT/DESCRIBE the triples as a select over vars s, p, o.
        """
        # Graph.query never runs SPARQL Update, but SERVICE would make outbound requests.
        if SPARQL_SERVICE_RE.search(query):
            raise ValueError("SERVICE (federated queries) is not allowed")

        result = self.graph.query(query, initNs=self.sparql_prefixes())

        if result.type == "ASK":
            return {"type": "ask", "boolean": bool(result.askAnswer)}

        if result.type == "SELECT":
            vars_ = [str(v) for v in (result.vars or [])]
            rows_iter = (list(row) for row in result)
        else:  # CONSTRUCT / DESCRIBE
            vars_ = ["s", "p", "o"]
            rows_iter = (list(t) for t in cast(Graph, result.graph))

        rows = []
        truncated = False
        for row in rows_iter:
            if len(rows) >= limit:
                truncated = True
                break
            rows.append([self.term_json(t) for t in row])

        return {"type": "select", "vars": vars_, "rows": rows, "truncated": truncated}

    def instance_types(self) -> dict[URIRef, set[URIRef]]:
        """Returns the instances and the classes of which theyre an instance of

        Returns:
            dict[URIRef, set[URIRef]]: {instance: set of classes}
        """
        types = {}
        classes = self.get_classes()
        for s, p, o in self.graph.triples((None, RDF.type, None)):
            if o in classes:
                types.setdefault(s, set()).add(o)
        return types

    def ancestors(self, instance: URIRef) -> set[URIRef]:
        seen = set()
        while instance in self.parent_map:
            instance = self.parent_map[instance]
            seen.add(instance)
        return seen
    
    def most_specific(self, types: set[URIRef]) -> URIRef:
        if len(types) == 1:
            return next(iter(types))
        for t in types:
            others = types - {t}
            if others <= self.ancestors(t):
                return t
        raise ValueError(f"no single most-specific type among {types}")

    def instance_type(self) -> dict[URIRef, URIRef]:
        return {inst: self.most_specific(types)
                for inst, types in self.instance_types().items()}

    def get_most_specific_counts(self) -> dict[URIRef, int]:
        counter = defaultdict(int)
        for k, v in self.instance_type().items():
            counter[v] += 1
        return counter

    def total_counts(self) -> dict[URIRef, int]:
        totals = defaultdict(int)
        direct = self.get_most_specific_counts()
        for cls, count in direct.items():
            totals[cls] += count
            for ancestor in self.ancestors(cls):
                totals[ancestor] += count
        return dict(totals)

    def instance_data(self) -> dict[URIRef, dict[str, dict]]:
        """Returns literal values and object-links for every instance.

        Returns:
            dict[instance, {"literals": {pred: [values]}, "links": {pred: [targets]}}]
        """
        data = {}
        for instance in self.instance_types():
            literals: dict[URIRef, list] = {}
            links: dict[URIRef, list[URIRef]] = {}
            for p, o in self.graph.predicate_objects(instance):
                if p == RDF.type:
                    continue
                if isinstance(o, Literal):
                    p = cast(URIRef, p)
                    literals.setdefault(p, []).append(o)
                elif isinstance(o, URIRef):
                    p = cast(URIRef, p)
                    links.setdefault(p, []).append(o)
            data[instance] = {"literals": literals, "links": links}
        return data
    
    def inverse_pairs(self) -> dict[URIRef, URIRef]:
        pairs = {}
        for s, p, o in self.graph.triples((None, OWL.inverseOf, None)):
            pairs[s] = o
            pairs[o] = s
        return pairs

    def canonical_props(self, data: dict, preferred: set[str]) -> set[URIRef]:
        pairs = self.inverse_pairs()
        counts = defaultdict(int)
        for d in data.values():
            for pred in d["links"]:
                counts[pred] += 1
            for pred in d["literals"]:
                counts[pred] += 1    

        canonical = set()
        seen = set()
        for prop in counts:
            if prop in seen:
                continue
            inverse = pairs.get(prop)
            seen.add(prop)
            if inverse is None:
                canonical.add(prop)
                continue
            seen.add(inverse)
            name = str(prop).rsplit("#", 1)[-1]
            inverse_name = str(inverse).rsplit("#", 1)[-1]
            if name in preferred:
                canonical.add(prop)
            elif inverse_name in preferred:
                canonical.add(inverse)
            else:
                canonical.add(prop if counts[prop] >= counts[inverse] else inverse)
        return canonical

    def build_edges(self, data: dict, canonical: set[URIRef]) -> list[tuple[URIRef, URIRef, URIRef]]:
        edges = []
        for inst, d in data.items():
            for pred, targets in d["links"].items():
                if pred in canonical:
                    edges.extend((inst, t, pred) for t in targets)
        return edges

    @staticmethod
    def local_name(uri: URIRef) -> str:
        return str(uri).rsplit("#", 1)[-1]

    def label(self) -> dict[URIRef, str]:
        returndict = {}
        for instance, val in self.instance_data().items():
            if not val.get("literals"):
                returndict[instance] = RDFSource.local_name(instance)
                continue
            
            literals: dict[URIRef, list[Literal]] = cast(dict[URIRef, list[Literal]], val.get("literals"))
            if not literals.get(RDFS.label):
                returndict[instance] = RDFSource.local_name(instance)
                continue
            labels: list[Literal] = cast(list[Literal], literals.get(RDFS.label))
            returndict[instance] = str(labels[0])
                
        return returndict

    def degree(self, edges: list[tuple[URIRef, URIRef, URIRef]]) -> dict[URIRef, int]:
        counts = defaultdict(int)
        for s, o, p in edges:
            counts[s] += 1
            counts[o] += 1
        return {inst: counts.get(inst, 0) for inst in self.instance_types()}

    def incoming_counts(self, edges: list[tuple[URIRef, URIRef, URIRef]]) -> dict[URIRef, int]:
        counts = defaultdict(int)
        for s, o, p in edges:
            counts[o] += 1
        return dict(counts)

    def param_classes(self, edges: list[tuple[URIRef, URIRef, URIRef]],
                    max_instances: int = 10, min_avg_indegree: float = 50.0) -> set[URIRef]:
        incoming = self.incoming_counts(edges)
        totals = self.total_counts()
        instance_type = self.instance_type()

        by_class = defaultdict(list)
        for inst, cls in instance_type.items():
            by_class[cls].append(inst)

        params = set()
        for cls, total in totals.items():
            if total > max_instances:
                continue
            instances = by_class.get(cls, [])
            if not instances:
                continue
            avg = sum(incoming.get(i, 0) for i in instances) / len(instances)
            if avg >= min_avg_indegree:
                params.add(cls)
        return params

    def class_instances(self) -> dict[URIRef, list[URIRef]]:
        by_class = defaultdict(list)
        for inst, cls in self.instance_type().items():
            by_class[cls].append(inst)
        return dict(by_class)

    def facet_candidates(self, data: dict, max_literal_values: int = 80,
                        max_link_values: int = 150) -> dict[URIRef, dict[URIRef, dict]]:
        by_class = self.class_instances()
        result = defaultdict(dict)

        for cls, instances in by_class.items():
            n = len(instances)
            literal_values = defaultdict(set)
            link_values = defaultdict(set)
            for inst in instances:
                d = data[inst]
                for pred, vals in d["literals"].items():
                    literal_values[pred].update(vals)
                for pred, vals in d["links"].items():
                    link_values[pred].update(vals)

            for pred, values in literal_values.items():
                distinct = len(values)
                if distinct <= max_literal_values and distinct < n / 2:
                    result[cls][pred] = {"kind": "literal", "distinct": distinct}

            for pred, values in link_values.items():
                distinct = len(values)
                if distinct <= max_link_values and distinct < n / 2:
                    result[cls][pred] = {"kind": "link", "distinct": distinct}

        return dict(result)

    def facet_partition(self, data: dict, instances: list[URIRef], pred: URIRef, kind: str) -> frozenset:
        groups = defaultdict(set)
        bucket = "literals" if kind == "literal" else "links"
        for inst in instances:
            values = data[inst].get(bucket, {}).get(pred)
            if not values:
                continue
            key = tuple(sorted(str(v) for v in values))
            groups[key].add(inst)
        return frozenset(frozenset(g) for g in groups.values())

    def drop_redundant_literal_facets(self, data: dict, facets: dict[URIRef, dict[URIRef, dict]]) -> dict:
        by_class = self.class_instances()
        cleaned = {}
        for cls, props in facets.items():
            instances = by_class[cls]
            literal_preds = [p for p, info in props.items() if info["kind"] == "literal"]
            link_preds = [p for p, info in props.items() if info["kind"] == "link"]
            link_partitions = {p: self.facet_partition(data, instances, p, "link") for p in link_preds}

            kept = dict(props)
            for lp in literal_preds:
                lit_partition = self.facet_partition(data, instances, lp, "literal")
                if any(lit_partition == link_partition for link_partition in link_partitions.values()):
                    del kept[lp]
            cleaned[cls] = kept
        return cleaned

    def property_kind(self, data: dict) -> dict[URIRef, str]:
        kinds = {}
        for s, p, o in self.graph.triples((None, RDF.type, OWL.ObjectProperty)):
            kinds[s] = "object"
        for s, p, o in self.graph.triples((None, RDF.type, OWL.DatatypeProperty)):
            kinds[s] = "datatype"
        for d in data.values():
            for pred in d["literals"]:
                kinds.setdefault(pred, "datatype")
            for pred in d["links"]:
                kinds.setdefault(pred, "object")
        return kinds

    def property_domain_range(self) -> tuple[dict[URIRef, URIRef], dict[URIRef, URIRef]]:
        domain, range_ = {}, {}
        for s, p, o in self.graph.triples((None, RDFS.domain, None)):
            domain[s] = o
        for s, p, o in self.graph.triples((None, RDFS.range, None)):
            range_[s] = o
        return domain, range_

    def infer_domain_range(self, data: dict) -> tuple[dict[URIRef, set], dict[URIRef, set]]:
        instance_type = self.instance_type()
        domains, ranges = defaultdict(set), defaultdict(set)
        for inst, d in data.items():
            cls = instance_type.get(inst)
            if cls is None:
                continue
            for pred in d["literals"]:
                domains[pred].add(cls)
            for pred, targets in d["links"].items():
                domains[pred].add(cls)
                for t in targets:
                    tcls = instance_type.get(t)
                    if tcls:
                        ranges[pred].add(tcls)
        return dict(domains), dict(ranges)

    def properties(self, data: dict, canonical: set[URIRef]) -> dict[URIRef, dict]:
        kinds = self.property_kind(data)
        declared_domain, declared_range = self.property_domain_range()
        inferred_domain, inferred_range = self.infer_domain_range(data)
        pairs = self.inverse_pairs()

        counts = defaultdict(int)
        for d in data.values():
            for pred, vals in d["literals"].items():
                counts[pred] += len(vals)
            for pred, vals in d["links"].items():
                counts[pred] += len(vals)

        result = {}
        for prop, kind in kinds.items():
            domain = {declared_domain[prop]} if prop in declared_domain else inferred_domain.get(prop, set())
            range_ = {declared_range[prop]} if prop in declared_range else inferred_range.get(prop, set())
            result[prop] = {
                "label": RDFSource.local_name(prop),
                "kind": kind,
                "domain": domain,
                "range": range_,
                "inverse": pairs.get(prop),
                "canonical": prop in canonical,
                "count": counts.get(prop, 0),
            }
        return result

    def restriction_text(self, bnode) -> str:
        on_prop = self.graph.value(bnode, OWL.onProperty)
        on_prop = cast(URIRef, on_prop)
        prop_name = RDFSource.local_name(on_prop) if on_prop else "?"

        some = self.graph.value(bnode, OWL.someValuesFrom)
        if some is not None:
            some = cast(URIRef, some)
            return f"{prop_name} some {RDFSource.local_name(some)}"

        on_class = self.graph.value(bnode, OWL.onClass)
        qual_card = self.graph.value(bnode, OWL.qualifiedCardinality)
        if qual_card is not None and on_class is not None:
            on_class = cast(URIRef, on_class)
            return f"{prop_name} exactly {qual_card} {RDFSource.local_name(on_class)}"

        return prop_name

    def class_restrictions(self) -> dict[URIRef, list[str]]:
        restrictions = defaultdict(list)
        for s, p, o in self.graph.triples((None, RDFS.subClassOf, None)):
            if isinstance(o, BNode):
                restrictions[s].append(self.restriction_text(o))
        return dict(restrictions)

    def disjoint_with(self) -> dict[URIRef, set[URIRef]]:
        disjoint = defaultdict(set)
        for s, p, o in self.graph.triples((None, OWL.disjointWith, None)):
            disjoint[s].add(o)
            disjoint[o].add(s)
        return dict(disjoint)

    def search_index(self, labels: dict, instance_type: dict) -> list[tuple[str, str, str, str]]:
        return [
            (normalize(str(label)), RDFSource.local_name(inst), str(label), RDFSource.local_name(instance_type[inst]))
            for inst, label in labels.items()
        ]

    def search(self, index: list[tuple[str, str, str, str]], query: str, limit: int = 20) -> list[dict]:
        q = normalize(query.strip())
        if not q:
            return []
        prefix_matches = []
        contains_matches = []
        for norm_label, node_id, label, cls in index:
            if norm_label.startswith(q):
                prefix_matches.append({"id": node_id, "label": label, "cls": cls})
            elif q in norm_label:
                contains_matches.append({"id": node_id, "label": label, "cls": cls})
        return (prefix_matches + contains_matches)[:limit]

    def node_detail(self, data: dict, labels: dict, instance_type: dict, node_id: str) -> dict | None:
        instance = URIRef(self.main_ns + node_id)
        if instance not in data:
            return None
        d = data[instance]
        return {
            "id": node_id,
            "label": str(labels.get(instance, node_id)),
            "cls": RDFSource.local_name(instance_type[instance]),
            "literals": {
                RDFSource.local_name(p): [str(v) for v in vals]
                for p, vals in d["literals"].items()
            },
            "links": {
                RDFSource.local_name(p): [RDFSource.local_name(v) for v in vals]
                for p, vals in d["links"].items()
            },
        }

    def classes(self, edges: list, param_max_instances: int = 10,
                param_min_avg_indegree: float = 50.0) -> dict[URIRef, dict]:
        direct = self.get_most_specific_counts()
        total = self.total_counts()
        restrictions = self.class_restrictions()
        disjoint = self.disjoint_with()
        params = self.param_classes(edges, param_max_instances, param_min_avg_indegree)

        all_classes = set(direct) | set(total) | set(self.parent_map) | set(self.parent_map.values())
        result = {}
        for cls in all_classes:
            result[cls] = {
                "label": RDFSource.local_name(cls),
                "parent": self.parent_map.get(cls),
                "restrictions": restrictions.get(cls, []),
                "disjoint": [RDFSource.local_name(c) for c in disjoint.get(cls, set())],
                "direct": direct.get(cls, 0),
                "total": total.get(cls, 0),
                "param": cls in params,
            }
        return result

    def aggregates(self, edges: list) -> list[dict]:
        instance_type = self.instance_type()
        counts = defaultdict(int)
        for s, o, p in edges:
            sc = instance_type.get(s)
            oc = instance_type.get(o)
            if sc is None or oc is None:
                continue
            counts[(sc, p, oc)] += 1
        return [{"s": RDFSource.local_name(sc), "p": RDFSource.local_name(p), "o": RDFSource.local_name(oc), "count": c}
                for (sc, p, oc), c in counts.items()]
    
    def graph_payload(self, data: dict, edges: list, labels: dict, degrees: dict,
                    instance_type: dict) -> dict:
        prop_list = sorted({p for _, _, p in edges}, key=RDFSource.local_name)
        prop_index = {p: i for i, p in enumerate(prop_list)}

        nodes = [
            {
                "id": RDFSource.local_name(inst),
                "l": str(labels.get(inst, RDFSource.local_name(inst))),
                "c": RDFSource.local_name(instance_type[inst]),
                "d": degrees.get(inst, 0),
            }
            for inst in data
        ]

        compact_edges = [
            [RDFSource.local_name(s), RDFSource.local_name(o), prop_index[p]]
            for s, o, p in edges
        ]

        return {
            "props": [RDFSource.local_name(p) for p in prop_list],
            "nodes": nodes,
            "edges": compact_edges,
        }

    def schema_payload(self, edges: list, data: dict, canonical: set[URIRef],
                    preferred: set[str]) -> dict:
        class_recs = self.classes(edges)
        prop_recs = self.properties(data, canonical)
        agg = self.aggregates(edges)
        facets = self.drop_redundant_literal_facets(data, self.facet_candidates(data))

        return {
            "source": str(self.path),
            "main_ns": self.main_ns,
            "stats": {
                "triples": len(self.graph),
                "instances": len(self.instance_types()),
                "edges": len(edges),
            },
            "classes": [
                {
                    "id": RDFSource.local_name(c),
                    "label": rec["label"],
                    "parents": [RDFSource.local_name(rec["parent"])] if rec["parent"] else [],
                    "restrictions": rec["restrictions"],
                    "disjoint": rec["disjoint"],
                    "direct": rec["direct"],
                    "total": rec["total"],
                    "param": rec["param"],
                }
                for c, rec in class_recs.items()
            ],
            "props": [
                {"id": RDFSource.local_name(p),
                "label": rec["label"], "kind": rec["kind"],
                "domain": [RDFSource.local_name(c) for c in rec["domain"]],
                "range": [RDFSource.local_name(c) for c in rec["range"]],
                "inverse": RDFSource.local_name(rec["inverse"]) if rec["inverse"] else None,
                "canonical": rec["canonical"], "count": rec["count"]}
                for p, rec in prop_recs.items()
            ],
            "aggregates": agg,
            "facets": {
                RDFSource.local_name(cls): {
                    RDFSource.local_name(pred): {"kind": info["kind"], "distinct": info["distinct"]}
                    for pred, info in props.items()
                }
                for cls, props in facets.items()
            },
        }