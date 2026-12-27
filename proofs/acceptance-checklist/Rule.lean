/-! `omp-kit verify` runs acceptance boxes and hands the tracker their item NUMBERS (`br update --check-acceptance 1,3`).
So both sides must count the same lines. The rule is the tracker's own count, observed on br 0.7.6 (it ships no grammar):

* an item is optional white space, one bullet out of `-` `*` `+`, optional white space, `[ ]` with exactly one white
  character or `x` or `X` between the brackets; whatever follows is its text;
* a line inside a code fence is an example and no item. A fence opens with three or more "`" or "~" (an info text after
  "`" holds no "`"), closes with at least as many of the same and nothing else, and runs to the end when never closed;
* items are numbered 1, 2, 3 from the top.

A box is an item whose text starts with a `[tag]`. verify's documentation: an untagged item "is not a box", but keeps
its number ("its 1-based position among all checklist lines, tagged or not: the number br's --check-acceptance takes"). -/
namespace Rule

/-- White_Space of Unicode, which is what the tracker trims. -/
def white (c : Char) : Bool :=
  let n := c.toNat
  (9 ≤ n && n ≤ 13) || n = 32 || n = 0x85 || n = 0xA0 || n = 0x1680 || (0x2000 ≤ n && n ≤ 0x200A) ||
    n = 0x2028 || n = 0x2029 || n = 0x202F || n = 0x205F || n = 0x3000

def bullet (c : Char) : Bool := c = '-' || c = '*' || c = '+'

abbrev Line := List Char

/-- Is the line an item: is it ticked, and its text. -/
def item? (line : Line) : Option (Bool × Line) :=
  match line.dropWhile white with
  | b :: rest =>
    if bullet b then
      match rest.dropWhile white with
      | '[' :: m :: ']' :: text =>
        if m = 'x' || m = 'X' then some (true, text) else if white m then some (false, text) else none
      | _ => none
    else none
  | [] => none

/-- The first tag of a text: `[`, one or more characters that are no bracket, `]`. -/
def tag? (text : Line) : Option Line :=
  match text.dropWhile white with
  | '[' :: rest =>
    let tag := rest.takeWhile fun c => c != '[' && c != ']'
    if tag ≠ [] ∧ (rest.drop tag.length).head? = some ']' then some tag else none
  | _ => none

structure Fence where
  mark : Char
  length : Nat

def count (c : Char) (line : Line) : Nat := (line.takeWhile (· == c)).length

def opens? (line : Line) : Option Fence :=
  let l := line.dropWhile white
  if 3 ≤ count '`' l ∧ '`' ∉ l.drop (count '`' l) then some ⟨'`', count '`' l⟩
  else if 3 ≤ count '~' l then some ⟨'~', count '~' l⟩
  else none

def closes (f : Fence) (line : Line) : Bool :=
  let l := line.dropWhile white
  f.length ≤ count f.mark l && (l.drop (count f.mark l)).all white

structure Item where
  number : Nat
  ticked : Bool
  text : Line

/-- What each line is: `none`, or the item with its number. `next` is the number the next item gets. -/
def scan : Option Fence → Nat → List Line → List (Option Item)
  | _, _, [] => []
  | some f, next, line :: rest => none :: scan (if closes f line then none else some f) next rest
  | none, next, line :: rest =>
    match opens? line with
    | some f => none :: scan (some f) next rest
    | none =>
      match item? line with
      | some (ticked, text) => some ⟨next, ticked, text⟩ :: scan none (next + 1) rest
      | none => none :: scan none next rest

def isBox (e : Option Item) : Bool := (e.bind fun i => tag? i.text).isSome

/-- The boxes verify must see. -/
def boxes (doc : List Line) : List Item := ((scan none 1 doc).filter isBox).filterMap id

/-- What the tracker does with a list of numbers: which lines it ticks. -/
def ticks (numbers : List Nat) (doc : List Line) : List Bool :=
  (scan none 1 doc).map fun e => e.any fun i => numbers.contains i.number

/-! ## An item, said without an algorithm -/

theorem dropWhile_split (p : Char → Bool) (l : Line) :
    ∃ pre, l = pre ++ l.dropWhile p ∧ pre.all p := by
  refine ⟨l.takeWhile p, (List.takeWhile_append_dropWhile).symm, ?_⟩
  simp

theorem dropWhile_skip (p : Char → Bool) (pre rest : Line) (h : pre.all p) :
    (pre ++ rest).dropWhile p = rest.dropWhile p := by
  induction pre with
  | nil => rfl
  | cons a pre ih =>
    simp only [List.all_cons, Bool.and_eq_true] at h
    simp [h.1, ih h.2]

/-- A line is an item exactly when it has this shape, and the answer is its tick and its text. -/
theorem item_exactly (line : Line) (ticked : Bool) (text : Line) :
    item? line = some (ticked, text) ↔
      ∃ pre b gap m, line = pre ++ b :: gap ++ '[' :: m :: ']' :: text ∧ pre.all white ∧ bullet b ∧ gap.all white ∧
        (((m = 'x' ∨ m = 'X') ∧ ticked = true) ∨ (white m ∧ ticked = false)) := by
  constructor
  · intro h
    obtain ⟨pre, hpre, wpre⟩ := dropWhile_split white line
    unfold item? at h
    split at h
    · rename_i b rest hb
      split at h
      · rename_i isb
        obtain ⟨gap, hgap, wgap⟩ := dropWhile_split white rest
        split at h
        · rename_i m t hm
          have shape : ∀ t', t = t' → line = pre ++ b :: gap ++ '[' :: m :: ']' :: t' := by
            intro t' e
            rw [hpre, hb, hgap, hm, e]
            simp
          split at h
          · rename_i hx
            simp only [Option.some.injEq, Prod.mk.injEq] at h
            exact ⟨pre, b, gap, m, shape _ h.2, wpre, isb, wgap, .inl ⟨by simpa using hx, h.1.symm⟩⟩
          · split at h
            · rename_i hw
              simp only [Option.some.injEq, Prod.mk.injEq] at h
              exact ⟨pre, b, gap, m, shape _ h.2, wpre, isb, wgap, .inr ⟨hw, h.1.symm⟩⟩
            · simp at h
        · simp at h
      · simp at h
    · simp at h
  · rintro ⟨pre, b, gap, m, rfl, wpre, isb, wgap, h⟩
    have nb : white b = false := by
      simp only [bullet, Bool.or_eq_true, decide_eq_true_eq] at isb
      rcases isb with (rfl | rfl) | rfl <;> decide
    have no : white '[' = false := by decide
    unfold item?
    rw [List.append_assoc, dropWhile_skip white pre _ wpre]
    simp only [List.cons_append, List.dropWhile_cons, nb, Bool.false_eq_true, if_false, isb, if_true]
    rw [dropWhile_skip white gap _ wgap]
    simp only [List.dropWhile_cons, no, Bool.false_eq_true, if_false]
    rcases h with ⟨hx, rfl⟩ | ⟨hw, rfl⟩
    · simp [hx]
    · have : ¬ (m = 'x' ∨ m = 'X') := by
        rintro (rfl | rfl) <;> exact absurd hw (by decide)
      simp [this, hw]

/-! ## Numbers -/

/-- Every item gets a number, none twice and none left out: from the top they are next, next + 1, ... -/
theorem numbers (s : Option Fence) (next : Nat) (doc : List Line) :
    ((scan s next doc).filterMap id).map (·.number) = List.range' next ((scan s next doc).filterMap id).length := by
  induction doc generalizing s next with
  | nil => cases s <;> simp [scan]
  | cons line rest ih =>
    cases s with
    | some f => simpa [scan] using ih _ _
    | none =>
      simp only [scan]
      split
      · simpa using ih _ _
      · split
        · simp [ih, List.range'_succ]
        · simpa using ih _ _

theorem number_ge (s : Option Fence) (next : Nat) (doc : List Line) :
    ∀ i, some i ∈ scan s next doc → next ≤ i.number := by
  intro i hi
  have : i.number ∈ ((scan s next doc).filterMap id).map (·.number) :=
    List.mem_map.mpr ⟨i, by simpa using hi, rfl⟩
  rw [numbers] at this
  simp only [List.mem_range'_1] at this
  exact this.1

theorem same_number (s : Option Fence) (next : Nat) (doc : List Line) :
    ∀ i j, some i ∈ scan s next doc → some j ∈ scan s next doc → i.number = j.number → i = j := by
  induction doc generalizing s next with
  | nil => cases s <;> simp [scan]
  | cons line rest ih =>
    intro i j hi hj e
    cases s with
    | some f => simp only [scan, List.mem_cons, reduceCtorEq, false_or] at hi hj; exact ih _ _ i j hi hj e
    | none =>
      simp only [scan] at hi hj
      split at hi
      · simp_all only [List.mem_cons, reduceCtorEq, false_or]; exact ih _ _ i j hi hj e
      · split at hi
        · simp_all only [List.mem_cons, Option.some.injEq]
          rcases hi with rfl | hi <;> rcases hj with rfl | hj
          · rfl
          · have := number_ge _ _ _ _ hj; simp at e; omega
          · have := number_ge _ _ _ _ hi; simp at e; omega
          · exact ih _ _ i j hi hj e
        · simp_all only [List.mem_cons, reduceCtorEq, false_or]; exact ih _ _ i j hi hj e

/-- The claim, for every acceptance text: give the tracker the numbers of the boxes that ran, and it ticks a line
exactly when that line is a box. No box nobody ran is ticked, and no box that ran is left open. -/
theorem claim (doc : List Line) :
    ticks ((boxes doc).map (·.number)) doc = (scan none 1 doc).map isBox := by
  unfold ticks
  apply List.map_congr_left
  intro e he
  cases e with
  | none => rfl
  | some i =>
    rw [Bool.eq_iff_iff]
    simp only [Option.any_some, List.contains_iff_mem, List.mem_map, boxes, List.mem_filterMap, List.mem_filter, id]
    constructor
    · rintro ⟨j, ⟨e, ⟨hj, hb⟩, rfl⟩, hn⟩
      rwa [← same_number none 1 doc j i hj he hn]
    · intro hb
      exact ⟨i, ⟨some i, ⟨he, hb⟩, rfl⟩, rfl⟩

/-- Counted from the top, starting with 1. -/
theorem numbered (doc : List Line) :
    ((scan none 1 doc).filterMap id).map (·.number) = List.range' 1 ((scan none 1 doc).filterMap id).length :=
  numbers none 1 doc

/-! ## Cases. `⏎` stands for a new line, `⇥` for a tab and `␍` for a carriage return: one case is one line. -/

def lines : List String :=
  [["", "  ", "⇥", "\u00A0", "\u0085", "\uFEFF"], ["-", "*", "+", "1.", "•", ""], ["", " ", "  ", "⇥", "\u00A0"],
   ["[ ]", "[x]", "[X]", "[⇥]", "[]", "[  ]", "[-]"], ["[a] t", " [a] t", "⇥[a] t", " t", "", " [a t", " []", " [a]␍"]].foldl
    (fun starts nexts => starts.flatMap fun start => nexts.map (start ++ ·)) [""]

def parts : List String :=
  ["- [ ] [a] t", "* [x] [b] t", "- [ ] untagged", "```", "````", "~~~", "```sh", "``` a`b", "text"]

def documents : Nat → List String
  | 0 => [""]
  | n + 1 => parts.flatMap fun first => (documents n).map fun rest => if n = 0 then first else first ++ "⏎" ++ rest

/-- Every shape of one line, followed by a box whose number tells whether the line counted; every document of one to four
lines out of nine kinds; and a few by name. -/
def cases : List String :=
  lines.map (· ++ "⏎- [ ] [z] t") ++ documents 1 ++ documents 2 ++ documents 3 ++ documents 4 ++
  ["", "⏎", "> - [ ] [a] t", "- - [ ] [a] t", "- **[ ]** [a] t", "- [ ] [landed] t", "- [ ] [a] [b] t", "  ```⏎- [ ] [a] t⏎    ```  ⏎- [ ] [b] t",
   "~~~ a ~~~⏎- [ ] [a] t⏎~~~⏎- [ ] [b] t", "~~~~⏎- [ ] [a] t⏎~~~⏎- [ ] [b] t", "``⏎- [ ] [a] t⏎``", "- ```⏎- [ ] [a] t"]

def show? (line : String) : Option String :=
  let text := line.map fun c => if c = '⏎' then '\n' else if c = '⇥' then '\t' else if c = '␍' then '\r' else c
  let seen := (boxes ((text.splitOn "\n").map (·.toList))).map fun i =>
    s!"{i.number}{if i.ticked then "x" else "o"}{String.ofList ((tag? i.text).getD [])}"
  some (if seen.isEmpty then "no box" else " ".intercalate seen)

end Rule
