from unittest import TestCase

from drawing_challenge.game import Game, Round


class GameRoundTest(TestCase):
    def test_round_timing_and_final_scores(self):
        game = Game([
            Round(name="Tree", duration=30, filename="tree.png"),
            Round(name="Present", duration=60, filename="present.png"),
        ])
        game.players = {
            "a": {"name": "Holly", "avatar": "🎄", "scores": {0: 67}, "seen": 1_000},
            "b": {"name": "Snow", "avatar": "⛄", "scores": {0: 50, 1: 40}, "seen": 1_000},
        }

        self.assertEqual(game.phase(1_000), "lobby")
        game.advance(1_000)
        self.assertEqual(game.preview_end - game.preview_start, 5_000)
        self.assertEqual(game.phase(game.preview_end - 1), "preview")
        self.assertEqual(game.phase(game.preview_end), "drawing")
        self.assertEqual(game.phase(game.draw_end), "scoring")
        self.assertEqual(game.phase(game.close_at), "between")
        self.assertIsNone(game.snapshot(game.preview_end)["current"]["filename"])

        game.advance(game.close_at)
        final = game.snapshot(game.close_at)
        self.assertEqual(final["phase"], "finished")
        self.assertEqual([(row["name"], row["total"]) for row in final["rankings"]],
                         [("Snow", 90), ("Holly", 67)])
