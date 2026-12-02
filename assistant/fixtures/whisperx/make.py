# Writes WhisperX-style output files for a made-up meeting, using WhisperX's own writers (utils.py from
# whisperx 3.8.6, loaded straight from its file so the package's torch imports never run).
# Usage: python3 -I make.py <path to whisperx/utils.py> <output dir>
import importlib.util, sys, os

spec = importlib.util.spec_from_file_location("wxutils", sys.argv[1])
wx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wx)
out = sys.argv[2]

def words(text, start, end, speaker=None, untimed=()):
    ws = text.split(" ")
    step = (end - start) / len(ws)
    res = []
    for i, w in enumerate(ws):
        d = {"word": w}
        if w not in untimed:
            d.update(start=round(start + i * step, 3), end=round(start + (i + 1) * step - 0.05, 3), score=0.9)
        if speaker:
            d["speaker"] = speaker
        res.append(d)
    return res

def seg(start, end, text, speaker=None, untimed=()):
    s = {"start": start, "end": end, "text": " " + text, "words": words(text, start, end, speaker, untimed)}
    if speaker:
        s["speaker"] = speaker
    return s

board = {
    "language": "en",
    "segments": [
        seg(0.5, 4.2, "Good morning everyone, thanks for coming in early.", "SPEAKER_00"),
        seg(4.6, 9.8, "Let's start with the cash position before the raise.", "SPEAKER_00"),
        seg(10.4, 16.0, "We closed October with 480 thousand in the bank.", "SPEAKER_01", untimed=("480",)),
        seg(16.3, 21.5, "That covers about four months at the current burn.", "SPEAKER_01"),
        seg(22.0, 25.1, "And the placement, where are we with the brokers?", "SPEAKER_02"),
        seg(25.6, 27.0, "Mm.", None),
        seg(27.4, 33.9, "Two brokers came back. Argonaut wants a cornerstone first.", "SPEAKER_00"),
        seg(34.2, 38.0, "Then we need the cornerstone signed by Friday.", "SPEAKER_02"),
        seg(38.5, 42.0, "Agreed. I will send the draft terms tonight.", "SPEAKER_01"),
    ],
}
board["word_segments"] = [w for s in board["segments"] for w in s["words"]]

part2 = {
    "language": "zh",
    "segments": [
        {"start": 1.0, "end": 4.0, "text": "我们下周再确认交期。", "speaker": "SPEAKER_00",
         "words": [{"word": c, "start": 1.0 + i * 0.3, "end": 1.25 + i * 0.3, "score": 0.9, "speaker": "SPEAKER_00"} for i, c in enumerate("我们下周再确认交期。")]},
        {"start": 4.5, "end": 7.0, "text": "好的，没问题。", "speaker": "SPEAKER_01",
         "words": [{"word": c, "start": 4.5 + i * 0.3, "end": 4.75 + i * 0.3, "score": 0.9, "speaker": "SPEAKER_01"} for i, c in enumerate("好的，没问题。")]},
    ],
}

opts = {"max_line_width": None, "max_line_count": None, "highlight_words": False}
os.makedirs(out, exist_ok=True)
wx.get_writer("all", out)(board, "board meeting.m4a", opts)
wx.get_writer("json", out)(part2, "part 2.m4a", opts)
print("ok")
