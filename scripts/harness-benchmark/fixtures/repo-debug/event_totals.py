def count_events(events):
    total = 0
    for event in events:
        if event:
            total += 1
        return total
