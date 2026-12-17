from dataclasses import dataclass, field

@dataclass
class Settings():
    rdf_file: str = "data/univerzita_hierarchia.owl"
    rdf_file_format: str = "xml"
    base_path: str = "http://example.org/univerzita#"
    preferred_props: set[str] = field(default_factory=lambda: {"maZapisanyPredmet", "vyucuje"})
    param_max_instances: int = 10
    param_min_avg_indegree: float = 50.0
    sparql_max_rows: int = 2000