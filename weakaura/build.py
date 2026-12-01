"""Builds the Precision Crafting aura import string for ForeverAuras (WeakAuras format).

Re-implements the WeakAuras 2 export format in Python:
  "!WA:2!" + LibDeflate.EncodeForPrint( raw DEFLATE( LibSerialize( {m="d", d=aura, v=1421, s=version} ) ) )
then decodes the result again with an independent reader to verify it.

Usage: python3 weakaura/build.py
Writes downloads/PrecisionCrafting.weakaura.txt
"""
import os
import struct
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "downloads", "PrecisionCrafting.weakaura.txt")


class Mixed:
    """A Lua table with both an array part and a map part."""
    def __init__(self, array, mapping):
        self.array, self.mapping = array, mapping


# ---------- LibSerialize writer (version 1 format) ----------
ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789()"
R = dict(NIL=0, NUM_16_POS=1, NUM_24_POS=3, NUM_32_POS=5, BOOL_T=12, BOOL_F=13, STR_8=14, STR_16=15, STR_24=16,
         TABLE_8=17, TABLE_16=18, TABLE_24=19, ARRAY_8=20, ARRAY_16=21, ARRAY_24=22, MIXED_8=23, MIXED_16=24,
         MIXED_24=25, STRINGREF_8=26, STRINGREF_16=27, STRINGREF_24=28)
EMB = dict(STRING=0, TABLE=1, ARRAY=2, MIXED=3)


def req_bytes(n):
    for b, lim in ((1, 256), (2, 65536), (3, 16777216)):
        if n < lim:
            return b
    raise ValueError("too big")


def int_bytes(n, size):
    return n.to_bytes(size, "big")


class Writer:
    def __init__(self):
        self.out = bytearray()
        self.str_refs = {}

    def byte(self, v):
        self.out.append(v)

    def obj(self, o):
        if o is None:
            self.byte(8 * R["NIL"])
        elif isinstance(o, bool):
            self.byte(8 * (R["BOOL_T"] if o else R["BOOL_F"]))
        elif isinstance(o, int):
            self.number(o)
        elif isinstance(o, str):
            self.string(o)
        elif isinstance(o, (dict, list, Mixed)):
            self.table(o)
        else:
            raise TypeError(type(o))

    def number(self, n):
        if 0 <= n < 128:
            self.byte(n * 2 + 1)
        elif -4096 < n < 4096:
            sign = 8 if n < 0 else 0
            v = abs(n) * 16 + sign + 4
            self.byte(v % 256)
            self.byte(v // 256)
        else:
            sign = 8 if n < 0 else 0
            n = abs(n)
            size = 2 if n < 65536 else 3 if n < 16777216 else 4 if n < 4294967296 else 7
            idx = {2: R["NUM_16_POS"], 3: R["NUM_24_POS"], 4: R["NUM_32_POS"], 7: 7}[size]
            self.byte(sign + 8 * idx)
            self.out += int_bytes(n, size)

    def string(self, s):
        data = s.encode("utf-8")
        if s in self.str_refs:
            ref = self.str_refs[s]
            size = req_bytes(ref)
            self.byte(8 * (R["STRINGREF_8"] + size - 1))
            self.out += int_bytes(ref, size)
            return
        n = len(data)
        if n < 16:
            self.byte(16 * n + 4 * EMB["STRING"] + 2)
        else:
            size = req_bytes(n)
            self.byte(8 * (R["STR_8"] + size - 1))
            self.out += int_bytes(n, size)
        self.out += data
        if n > 2:
            self.str_refs[s] = len(self.str_refs) + 1

    def table(self, t):
        if isinstance(t, list):
            arr, mp = t, {}
        elif isinstance(t, Mixed):
            arr, mp = t.array, t.mapping
        else:
            arr, mp = [], t
        a, m = len(arr), len(mp)
        if m == 0:
            if a < 16:
                self.byte(16 * a + 4 * EMB["ARRAY"] + 2)
            else:
                size = req_bytes(a)
                self.byte(8 * (R["ARRAY_8"] + size - 1))
                self.out += int_bytes(a, size)
            for v in arr:
                self.obj(v)
        elif a:
            if m < 5 and a < 5:
                self.byte(16 * ((m - 1) * 4 + a - 1) + 4 * EMB["MIXED"] + 2)
            else:
                size = max(req_bytes(m), req_bytes(a))
                self.byte(8 * (R["MIXED_8"] + size - 1))
                self.out += int_bytes(a, size) + int_bytes(m, size)
            for v in arr:
                self.obj(v)
            for k, v in mp.items():
                self.obj(k)
                self.obj(v)
        else:
            if m < 16:
                self.byte(16 * m + 4 * EMB["TABLE"] + 2)
            else:
                size = req_bytes(m)
                self.byte(8 * (R["TABLE_8"] + size - 1))
                self.out += int_bytes(m, size)
            for k, v in mp.items():
                self.obj(k)
                self.obj(v)


def serialize(obj):
    w = Writer()
    w.byte(1)  # SERIALIZATION_VERSION
    w.obj(obj)
    return bytes(w.out)


# ---------- LibSerialize reader (independent check) ----------
class Reader:
    def __init__(self, data):
        self.d, self.i, self.str_refs, self.tab_refs = data, 0, [], []

    def b(self):
        v = self.d[self.i]
        self.i += 1
        return v

    def n(self, size):
        v = int.from_bytes(self.d[self.i:self.i + size], "big")
        self.i += size
        return v

    def s(self, length):
        v = self.d[self.i:self.i + length].decode("utf-8")
        self.i += length
        if length > 2:
            self.str_refs.append(v)
        return v

    def obj(self):
        t = self.b()
        if t % 2 == 1:
            return (t - 1) // 2
        if t % 4 == 2:
            kind, count = (t // 4) % 4, t // 16
            if kind == EMB["STRING"]:
                return self.s(count)
            if kind == EMB["TABLE"]:
                return self.map(count)
            if kind == EMB["ARRAY"]:
                return self.array(count)
            return self.mixed(count % 4 + 1, count // 4 + 1)
        if t % 8 == 4:
            v = (self.b() * 256 + t) // 16
            return -v if (t % 16) >= 8 else v
        idx = t // 8
        if idx == R["NIL"]:
            return None
        if idx in (1, 2, 3, 4, 5, 6, 7, 8):
            size = {1: 2, 2: 2, 3: 3, 4: 3, 5: 4, 6: 4, 7: 7, 8: 7}[idx]
            v = self.n(size)
            return -v if idx % 2 == 0 else v
        if idx == 9:
            v = struct.unpack(">d", self.d[self.i:self.i + 8])[0]
            self.i += 8
            return v
        if idx in (10, 11):
            length = self.b()
            v = float(self.d[self.i:self.i + length].decode())
            self.i += length
            return -v if idx == 11 else v
        if idx == R["BOOL_T"]:
            return True
        if idx == R["BOOL_F"]:
            return False
        if R["STR_8"] <= idx <= R["STR_24"]:
            return self.s(self.n(idx - R["STR_8"] + 1))
        if R["TABLE_8"] <= idx <= R["TABLE_24"]:
            return self.map(self.n(idx - R["TABLE_8"] + 1))
        if R["ARRAY_8"] <= idx <= R["ARRAY_24"]:
            return self.array(self.n(idx - R["ARRAY_8"] + 1))
        if R["MIXED_8"] <= idx <= R["MIXED_24"]:
            size = idx - R["MIXED_8"] + 1
            a = self.n(size)
            return self.mixed(a, self.n(size))
        if R["STRINGREF_8"] <= idx <= R["STRINGREF_24"]:
            return self.str_refs[self.n(idx - R["STRINGREF_8"] + 1) - 1]
        if 29 <= idx <= 31:
            return self.tab_refs[self.n(idx - 29 + 1) - 1]
        raise ValueError(f"unknown type byte {t}")

    def array(self, count):
        out = []
        self.tab_refs.append(out)
        for _ in range(count):
            out.append(self.obj())
        return out

    def map(self, count, out=None):
        if out is None:
            out = {}
            self.tab_refs.append(out)
        for _ in range(count):
            k = self.obj()
            out[k] = self.obj()
        return out

    def mixed(self, a, m):
        t = Mixed([], {})
        self.tab_refs.append(t)
        t.array = [self.obj() for _ in range(a)]
        self.map(m, t.mapping)
        return t


# ---------- LibDeflate print encoding ----------
def encode_for_print(data):
    out = []
    i = 0
    while i + 2 < len(data):
        cache = data[i] + data[i + 1] * 256 + data[i + 2] * 65536
        i += 3
        for _ in range(4):
            out.append(ALPHABET[cache % 64])
            cache //= 64
    cache, bits = 0, 0
    while i < len(data):
        cache += data[i] << bits
        bits += 8
        i += 1
    while bits > 0:
        out.append(ALPHABET[cache % 64])
        cache //= 64
        bits -= 6
    return "".join(out)


def decode_for_print(text):
    vals = [ALPHABET.index(c) for c in text]
    out = bytearray()
    i = 0
    while i + 3 < len(vals):
        cache = vals[i] + vals[i + 1] * 64 + vals[i + 2] * 4096 + vals[i + 3] * 262144
        out += bytes([cache % 256, (cache // 256) % 256, cache // 65536])
        i += 4
    cache, bits = 0, 0
    while i < len(vals):
        cache += vals[i] << bits
        bits += 6
        i += 1
    while bits >= 8:
        out.append(cache % 256)
        cache //= 256
        bits -= 8
    return bytes(out)


# ---------- The aura ----------
def aura():
    init = open(os.path.join(HERE, "init.lua")).read()
    trigger = open(os.path.join(HERE, "trigger.lua")).read()
    events = "PLAYER_ENTERING_WORLD TRADE_SKILL_SHOW TRADE_SKILL_LIST_UPDATE TRADE_SKILL_DATA_SOURCE_CHANGED CRAFT_SHOW CRAFT_UPDATE TRADE_SKILL_CLOSE CRAFT_CLOSE"
    anim = {"type": "none", "duration_type": "seconds", "easeType": "none", "easeStrength": 3}
    data = {
        "id": "Precision Crafting Export",
        "uid": "PrecCraftExport1",
        "internalVersion": 91,
        "regionType": "text",
        "displayText": "",
        "desc": "Saves your known recipes when you open a profession window and adds an 'Export recipes' "
                "button to it. Paste the line into Import on https://precision-forever.github.io/crafting/",
        "triggers": Mixed([{
            # Same custom trigger shape ForeverAuras' own auras use
            "trigger": {"type": "custom", "custom_type": "status", "check": "event", "events": events, "custom": trigger},
            "untrigger": {},
        }], {"activeTriggerMode": -10, "disjunctive": "any"}),
        "load": {"size": {"multi": {}}, "spec": {"multi": {}}, "class": {"multi": {}}, "talent": {"multi": {}}},
        "actions": {"init": {"do_custom": True, "custom": init}, "start": {}, "finish": {}},
        "animation": {"start": dict(anim), "main": dict(anim), "finish": dict(anim)},
        "conditions": [],
        "config": {},
        "authorOptions": [],
        "subRegions": [],
        "information": {},
        "anchorPoint": "CENTER",
        "selfPoint": "CENTER",
        "xOffset": 0,
        "yOffset": 0,
        "frameStrata": 1,
    }
    # ForeverAuras uses the WeakAuras wire format; version fields match what ForeverAuras exports
    return {"m": "d", "d": data, "v": 1421, "s": "1.3.5"}, init, trigger


def check_lua(init, trigger):
    """Compile the custom code under Lua 5.1 the way WeakAuras wraps it."""
    try:
        import lupa.lua51 as lupa
    except ImportError:
        print("(lupa not installed; skipped Lua syntax check)")
        return
    L = lupa.LuaRuntime()
    compile_ok = L.eval("function(s) local f, e = loadstring(s) return f ~= nil, e end")
    for name, src in (("init", "return function() %s\n end" % init), ("trigger", "return " + trigger)):
        ok, err = compile_ok(src)
        if not ok:
            sys.exit(f"{name} code does not compile: {err}")
        print(f"{name} code compiles under Lua 5.1")


def main():
    table, init, trigger = aura()
    check_lua(init, trigger)
    raw = serialize(table)
    comp = zlib.compressobj(9, zlib.DEFLATED, -15)
    deflated = comp.compress(raw) + comp.flush()
    encoded = "!WA:2!" + encode_for_print(deflated)

    # Verify: decode -> inflate -> deserialize, compare key fields
    body = decode_for_print(encoded[len("!WA:2!"):])
    inflated = zlib.decompress(body, -15)
    assert inflated == raw, "inflate mismatch"
    r = Reader(inflated)
    assert r.b() == 1, "bad version byte"
    back = r.obj()
    assert r.i == len(inflated), "trailing bytes"
    d = back["d"]
    assert back["m"] == "d" and back["v"] == 1421
    assert d["actions"]["init"]["custom"] == init
    assert d["triggers"].array[0]["trigger"]["custom"] == trigger
    assert d["triggers"].mapping == {"activeTriggerMode": -10, "disjunctive": "any"}
    assert d["internalVersion"] == 91 and d["frameStrata"] == 1
    print("round trip OK:", d["id"], "|", len(encoded), "chars")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        f.write(encoded + "\n")
    print("wrote", os.path.normpath(OUT))


if __name__ == "__main__":
    main()
