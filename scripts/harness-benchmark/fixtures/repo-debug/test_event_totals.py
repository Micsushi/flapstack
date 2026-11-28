import unittest

from event_totals import count_events


class CountEventsTest(unittest.TestCase):
    def test_counts_all_present_events(self):
        self.assertEqual(count_events(["a", None, "b"]), 2)

    def test_empty(self):
        self.assertEqual(count_events([]), 0)
