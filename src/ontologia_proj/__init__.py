from ontologia_proj.models.source import RDFSource
from ontologia_proj.models.settings import Settings
from rdflib import Namespace, RDF, URIRef
from pprint import pprint
from ontologia_proj.app import create_app

def main() -> None:
    app = create_app()
    app.run(debug=True)


