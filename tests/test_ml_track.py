"""Phase 5b: the machine-learning track. Model topics move off MLOps with their ids kept, NumPy
from scratch at L2-L3, and PyTorch code only on the torch lab when PyTorch is installed."""

from swe_tutor.capabilities import torch_installed
from swe_tutor.llm import generate

MOVED = ["ml-fundamentals", "ml-pytorch", "ml-evaluation", "ml-distributed-training"]


def test_model_topics_move_to_the_ml_track_with_their_ids(graph):
    for topic_id in MOVED:
        assert graph.topics[topic_id].track_id == "ml"
    assert graph.topics["ml-serving"].track_id == "mlops"
    assert graph.topics["ml-pytorch"].lab == "torch"
    assert graph.topics["ml-system-design"].target_level == 5
    # Learned before the split: the id is unchanged, so mastery still points at it.
    assert "ml-fundamentals" in graph.topics


def test_ml_is_numpy_from_scratch_and_torch_only_when_it_is_installed():
    assert generate.kinds_for("ml", 2)[0] == "code"
    assert "torch" not in generate.kinds_for("ml", 2)  # the kind list; torch is a lab, not a kind
    torch = generate.kinds_for("ml", 2, lab="torch")
    assert ("code" in torch) is torch_installed()
    assert generate.kinds_for("ml", 5) == ["design"]
    assert "code" not in generate.kinds_for_step("ml", "review", 2)


def test_the_writer_is_told_numpy_torch_or_a_simulation(db, graph):
    numpy = generate.item_request(db, graph, {}, "ml-autograd", 2, ["code", "numeric"], 2)
    assert "numpy" in numpy and "no torch" in numpy
    distributed = generate.item_request(db, graph, {}, "ml-distributed-training", 2, ["numeric", "code"], 2)
    assert "torch.distributed" in distributed and "single-process" in distributed
    if torch_installed():
        torch = generate.item_request(db, graph, {}, "ml-pytorch", 2, ["code", "numeric"], 2)
        assert "import torch" in torch and "CPU" in torch


def test_the_torch_lab_asks_for_code_only_when_pytorch_is_installed_and_the_phone_stops_at_l2(graph):
    from swe_tutor.engine.session import lab_kinds

    assert lab_kinds(graph, "ml-pytorch", 2) == (["code"] if torch_installed() else ["numeric"])
    assert generate.phone_eligible("ml", 2)
    assert not generate.phone_eligible("ml", 3)
