Component({
  properties: {
    rows: { type: Array, value: [] },
    words: { type: Object, value: {} },
    best: { type: Number, value: 0 },
    hits: { type: Number, value: 0 },
    total: { type: Number, value: 0 },
    lang: { type: String, value: "zh" }
  }
});
