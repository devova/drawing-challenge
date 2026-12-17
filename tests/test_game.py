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
        self.assertEqual(game.snapshot(game.close_at - 1, host=True)["completed_rounds"], 0)
        self.assertEqual(game.phase(game.close_at), "between")
        self.assertEqual(game.snapshot(game.close_at, host=True)["completed_rounds"], 1)
        self.assertIsNone(game.snapshot(game.preview_end)["current"]["filename"])

        game.advance(game.close_at)
        final = game.snapshot(game.close_at, host=True)
        self.assertEqual(final["phase"], "finished")
        self.assertFalse(final["winners_revealed"])
        self.assertNotIn("rankings", game.snapshot(game.close_at, player=game.players["a"]))
        game.winners_revealed_at = game.close_at
        revealed = game.snapshot(game.close_at + 750, player=game.players["a"])
        self.assertEqual(revealed["rankings"], final["rankings"])
        self.assertEqual(revealed["winners_revealed_at"], game.snapshot(game.close_at, host=True)["winners_revealed_at"])
        self.assertEqual(revealed["now"] - revealed["winners_revealed_at"], 750)
        self.assertEqual([(row["name"], row["total"]) for row in final["rankings"]],
                         [("Snow", 90), ("Holly", 67)])

    def test_finish_uses_only_completed_rounds(self):
        for finish_during_round in (False, True):
            with self.subTest(finish_during_round=finish_during_round):
                game = Game([
                    Round(name="Tree", duration=30, filename="tree.png"),
                    Round(name="Present", duration=30, filename="present.png"),
                ])
                player = {"name": "Holly", "avatar": "🎄", "scores": {}, "seen": 1_000}
                game.players["holly"] = player
                game.advance(1_000)
                self.assertFalse(game.finish(game.draw_end))
                player["scores"][0] = 65
                game.drawings[0] = {"Holly": ("first", b"first drawing")}
                self.assertIsNone(game.snapshot(game.close_at - 1, host=True)["gallery"])
                now = game.close_at
                if finish_during_round:
                    game.advance(now)
                    now = game.draw_end
                    player["scores"][1] = 90
                    game.drawings[1] = {"Holly": ("unfinished", b"unfinished drawing")}

                self.assertTrue(game.finish(now))
                final = game.snapshot(now, host=True, player=player)
                self.assertEqual(final["phase"], "finished")
                self.assertEqual(final["completed_rounds"], 1)
                self.assertEqual(final["rankings"][0]["scores"], {0: 65})
                self.assertEqual(final["player"]["total"], 65)
                self.assertEqual(final["gallery"]["round_number"], 1)
                self.assertEqual(final["gallery"]["entries"], [
                    {"name": "Holly", "score": 65, "drawing_id": "first"},
                ])
                self.assertNotIn("gallery", game.snapshot(now, player=player))
                self.assertFalse(game.finish(now))
