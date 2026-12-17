#!/usr/bin/env python
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

from ontologia_proj.models.settings import Settings
from ontologia_proj.models.source import RDFSource

STATIC_DIR = Path(__file__).resolve().parent.parent.parent / "static"


def create_app(settings: Settings | None = None) -> Flask:
    settings = settings or Settings()
    app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="/static")

    @app.get("/")
    def index():
        return send_from_directory(str(app.static_folder), "index.html")

    source = RDFSource(settings.rdf_file, settings.rdf_file_format)
    # print(source.get_classes())
    data = source.instance_data()
    canonical = source.canonical_props(data, settings.preferred_props)
    edges = source.build_edges(data, canonical)
    labels = source.label()
    degrees = source.degree(edges)
    instance_type = source.instance_type()

    schema = source.schema_payload(edges, data, canonical, settings.preferred_props)
    graph = source.graph_payload(data, edges, labels, degrees, instance_type)
    search_idx = source.search_index(labels, instance_type)

    @app.get("/api/schema")
    def get_schema():
        return jsonify(schema)

    @app.get("/api/graph")
    def get_graph():
        return jsonify(graph)

    @app.get("/api/node")
    def get_node():
        node_id = request.args.get("id", "")
        detail = source.node_detail(data, labels, instance_type, node_id)
        if detail is None:
            return jsonify({"error": "not found"}), 404
        return jsonify(detail)

    @app.get("/api/search")
    def search():
        q = request.args.get("q", "")
        return jsonify(source.search(search_idx, q))

    @app.post("/api/sparql")
    def sparql():
        body = request.get_json(silent=True) or {}
        query = body.get("query", "")
        if not query.strip():
            return jsonify({"error": "empty query"}), 400
        try:
            return jsonify(source.sparql(query, limit=settings.sparql_max_rows))
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
        except Exception as e:  # rdflib raises various parse/eval errors
            return jsonify({"error": f"{type(e).__name__}: {e}"}), 400

    return app