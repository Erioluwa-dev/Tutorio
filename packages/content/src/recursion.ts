// DRAFT content: recursion curriculum seed (C-001).
// Answer keys were verified by executing the Python snippets (see the Architect's
// verify scripts). Human review is pending; status stays `draft` and becomes
// `reviewed` only after a human signs off on the answer keys.
import type { Curriculum, Question } from "@tutorio/core";

const CID = "cur-recursion";

const py = (code: string): string => "```python\n" + code + "\n```";

type Opt = [id: string, text: string];

interface Spec {
  id: string;
  concept: string;
  difficulty: number;
  prompt: string;
  answer?: string;
  options?: Opt[];
  rubric?: string;
  transfer?: boolean;
  hints: string[];
}

function q(s: Spec): Question {
  const type = s.rubric !== undefined ? "free_text" : s.options ? "multiple_choice" : "exact_value";
  return {
    id: s.id,
    concept_ids: [s.concept],
    variant_group: s.id.replace(/-\d+$/, ""),
    difficulty: s.difficulty,
    answer_type: type,
    prompt: s.prompt,
    ...(s.options ? { options: s.options.map(([id, text]) => ({ id, text })) } : {}),
    ...(s.answer !== undefined ? { expected_answer: s.answer } : {}),
    ...(s.rubric !== undefined ? { rubric: s.rubric } : {}),
    authored_hints: s.hints,
    is_transfer: s.transfer ?? false,
    source: "authored",
  };
}

const FN_RETURN_1 = `def add_one(x):
    return x + 1

print(add_one(add_one(3)))`;
const FN_RETURN_2 = `def double(x):
    return x * 2

result = double(4) + double(1)`;
const FN_NONE_1 = `def greet(name):
    print("Hi " + name)

x = greet("Ada")`;
const FN_NONE_2 = `def square(x):
    y = x * x

print(square(3))`;
const FN_TRANSFER_1 = `def f(x):
    return x - 1

def g(x):
    return f(x) * f(x)

print(g(5))`;
const CS_FRAMES_1 = `def a():
    b()

def b():
    c()

def c():
    return 1

a()`;
const CS_LOCAL_1 = `def f(n):
    x = n * 10
    if n > 0:
        f(n - 1)
    return x

print(f(2))`;
const CS_ORDER_1 = `def a():
    b()

def b():
    c()

def c():
    pass

a()`;
const CS_ORDER_2 = `def a():
    print("a start")
    b()
    print("a end")

def b():
    print("b")

a()`;
const CS_PEAK = `def countdown(n):
    if n == 0:
        return
    countdown(n - 1)

countdown(3)`;
const BC_IDENTIFY_1 = `def fact(n):
    if n == 0:
        return 1
    return n * fact(n - 1)`;
const BC_MISSING_1 = `def count(n):
    print(n)
    count(n - 1)

count(3)`;
const BC_MISSING_2 = `def fact(n):
    if n == 0:
        return 1
    return n * fact(n - 1)

fact(-1)`;
const BC_VALUE_1 = `def power(b, e):
    if e == 0:
        return ____
    return b * power(b, e - 1)

print(power(2, 3))  # should print 8`;
const BC_VALUE_2 = `def sum_list(items):
    if items == []:
        return ____
    return items[0] + sum_list(items[1:])

print(sum_list([1, 2, 3]))  # should print 6`;
const BC_TRANSFER_1 = `def fib(n):
    if n == 0:
        return 0
    return fib(n - 1) + fib(n - 2)

fib(2)`;
const RC_EVAL_1 = `def total(n):
    if n == 0:
        return 0
    return n + total(n - 1)

print(total(4))`;
const RC_FILL_1 = `def total(n):
    if n == 0:
        return 0
    return n + total(____)

print(total(3))  # should print 6`;
const RC_FILL_2 = `def digits(n):
    if n < 10:
        return 1
    return 1 + digits(____)

print(digits(123))  # should print 3`;
const RC_TRANSFER_1 = `def is_even(n):
    if n == 0:
        return True
    if n == 1:
        return False
    return ____`;
const TR_UNWIND_1 = `def f(n):
    if n == 1:
        return 1
    return 2 * f(n - 1)

print(f(4))`;
const TR_UNWIND_2 = `def g(s):
    if len(s) <= 1:
        return s
    return g(s[1:]) + s[0]

print(g("abc"))`;
const TR_ORDER_1 = `def show(n):
    if n == 0:
        return
    show(n - 1)
    print(n)

show(3)`;
const TR_ORDER_2 = `def show(n):
    if n == 0:
        return
    print(n)
    show(n - 1)
    print(n)

show(2)`;
const TR_TRANSFER_1 = `def mystery(a, b):
    if b == 0:
        return a
    return mystery(b, a % b)

print(mystery(48, 18))`;
const TREE_FIB = `def fib(n):
    if n < 2:
        return n
    return fib(n - 1) + fib(n - 2)`;
const TREE_TRANSFER_1 = `def paths(r, c):
    if r == 0 or c == 0:
        return 1
    return paths(r - 1, c) + paths(r, c - 1)

print(paths(2, 2))`;

const questions: Question[] = [
  // ---- functions ----
  q({
    id: "fn-return-1", concept: "functions", difficulty: 1, answer: "5",
    prompt: `What does this program print?\n\n${py(FN_RETURN_1)}`,
    hints: ["Work from the inside out: which call happens first?", "The inner call returns a value, and that value becomes the argument of the outer call."],
  }),
  q({
    id: "fn-return-2", concept: "functions", difficulty: 1, answer: "10",
    prompt: `After this code runs, what is the value of \`result\`?\n\n${py(FN_RETURN_2)}`,
    hints: ["Each call to double produces a value you can use like a number.", "Evaluate both calls, then do the addition."],
  }),
  q({
    id: "fn-none-1", concept: "functions", difficulty: 2, answer: "None",
    prompt: `After this code runs, what is the value of \`x\`? Answer with the exact value.\n\n${py(FN_NONE_1)}`,
    hints: ["Look at what greet does: does it hand a value back to the caller?", "Printing shows text on the screen; it is not the same as giving a value back.", "A function like def shout(s): print(s.upper()) shows text but gives nothing back to the line that called it."],
  }),
  q({
    id: "fn-none-2", concept: "functions", difficulty: 2, answer: "b",
    prompt: `What value does \`square(3)\` evaluate to in the code below?\n\n${py(FN_NONE_2)}`,
    options: [["a", "9"], ["b", "None"], ["c", "3"], ["d", "It raises an error"]],
    hints: ["Check whether the function contains a return statement.", "Computing a value inside a function does not send it back by itself."],
  }),
  q({
    id: "fn-transfer-1", concept: "functions", difficulty: 2, answer: "16", transfer: true,
    prompt: `What does this program print?\n\n${py(FN_TRANSFER_1)}`,
    hints: ["Find the value of f(5) first.", "g uses the returned value of f twice."],
  }),

  // ---- call-stack ----
  q({
    id: "cs-frames-1", concept: "call-stack", difficulty: 2, answer: "3",
    prompt: `While \`c\` is running, how many function frames for a, b and c are on the call stack at that moment? Do not count the main program.\n\n${py(CS_FRAMES_1)}`,
    hints: ["A frame is created when a function is called and removed when it returns.", "Has a returned before b is called?"],
  }),
  q({
    id: "cs-local-1", concept: "call-stack", difficulty: 3, answer: "20",
    prompt: `What does this program print?\n\n${py(CS_LOCAL_1)}`,
    hints: ["Each call to f gets its own copy of x.", "The outer call finishes with its own x, no matter what the inner calls did.", "Two people each keeping a private notepad: one writing on theirs does not change the other's."],
  }),
  q({
    id: "cs-order-1", concept: "call-stack", difficulty: 2, answer: "c",
    prompt: `Which call finishes (returns) first?\n\n${py(CS_ORDER_1)}`,
    options: [["a", "a()"], ["b", "b()"], ["c", "c()"], ["d", "They all finish at the same time"]],
    hints: ["The most recently started call is on top of the stack.", "A call cannot finish until the calls it made have finished."],
  }),
  q({
    id: "cs-order-2", concept: "call-stack", difficulty: 3, answer: "a end",
    prompt: `What is the LAST line this program prints? Give the line exactly as printed.\n\n${py(CS_ORDER_2)}`,
    hints: ["Which print statements run before b is called, and which after b returns?", "Control returns to a only after b has finished."],
  }),
  q({
    id: "cs-peak", concept: "call-stack", difficulty: 3, answer: "4", transfer: true,
    prompt: `What is the maximum number of \`countdown\` frames on the stack at the same time? Do not count the main program.\n\n${py(CS_PEAK)}`,
    hints: ["List every value of n that countdown is called with.", "Frames only disappear after the call at the base case returns."],
  }),

  // ---- base-case ----
  q({
    id: "bc-identify-1", concept: "base-case", difficulty: 2, answer: "b",
    prompt: `Which line is the base case result of \`fact\`, the line that ends the recursion by returning without calling fact again?\n\n${py(BC_IDENTIFY_1)}`,
    options: [["a", "def fact(n):"], ["b", "return 1"], ["c", "return n * fact(n - 1)"]],
    hints: ["The base case is the simplest input, answered directly.", "Which return statement does not call fact?"],
  }),
  q({
    id: "bc-missing-1", concept: "base-case", difficulty: 2, answer: "b",
    prompt: `What happens when this program runs?\n\n${py(BC_MISSING_1)}`,
    options: [["a", "It prints 3, 2, 1 and then stops"], ["b", "It prints numbers until Python raises a RecursionError"], ["c", "It prints 3, 2, 1, 0 and then stops"]],
    hints: ["Is there any condition that stops the calls?", "Python limits how deep the call stack can grow."],
  }),
  q({
    id: "bc-missing-2", concept: "base-case", difficulty: 3, answer: "c",
    prompt: `What happens when this program runs?\n\n${py(BC_MISSING_2)}`,
    options: [["a", "It returns 1"], ["b", "It returns -1"], ["c", "RecursionError"], ["d", "It returns 0"]],
    hints: ["Follow the values of n starting from -1.", "Does n ever equal 0 if it keeps getting smaller?"],
  }),
  q({
    id: "bc-value-1", concept: "base-case", difficulty: 3, answer: "1",
    prompt: `What value belongs in the blank so the program prints 8? Answer with a single number.\n\n${py(BC_VALUE_1)}`,
    hints: ["The base value is what combines correctly with the multiplications above it.", "What number leaves a product unchanged when you multiply by it?"],
  }),
  q({
    id: "bc-value-2", concept: "base-case", difficulty: 2, answer: "0",
    prompt: `What value belongs in the blank so the program prints 6? Answer with a single number.\n\n${py(BC_VALUE_2)}`,
    hints: ["The empty list has nothing to add up.", "What number leaves a sum unchanged when you add it?"],
  }),
  q({
    id: "bc-transfer-1", concept: "base-case", difficulty: 3, answer: "a", transfer: true,
    prompt: `This fib has a base case only for n == 0. What happens when it runs?\n\n${py(BC_TRANSFER_1)}`,
    options: [["a", "RecursionError"], ["b", "It returns 1"], ["c", "It returns 0"]],
    hints: ["Trace fib(2), then the calls it makes.", "One of the calls goes to a value that skips past the base case.", "A staircase with a stop sign only on step 0 does not help someone who steps from 1 down to -1."],
  }),

  // ---- recursive-case ----
  q({
    id: "rc-eval-1", concept: "recursive-case", difficulty: 2, answer: "10",
    prompt: `What does this program print?\n\n${py(RC_EVAL_1)}`,
    hints: ["Expand total(4) into n + total(n - 1) step by step.", "The sum adds 4 + 3 + 2 + 1 plus the base value."],
  }),
  q({
    id: "rc-progress-1", concept: "recursive-case", difficulty: 2, answer: "c",
    prompt: `A function starts with \`if n <= 0: return 0\` and is called with a positive n. Which recursive call makes progress toward that base case?`,
    options: [["a", "total(n)"], ["b", "total(n + 1)"], ["c", "total(n - 1)"], ["d", "total(n * 2)"]],
    hints: ["Progress means the input gets closer to the base case.", "Which choices move n toward 0?"],
  }),
  q({
    id: "rc-fill-1", concept: "recursive-case", difficulty: 3, answer: "b",
    prompt: `Which expression belongs in the blank so the program prints 6?\n\n${py(RC_FILL_1)}`,
    options: [["a", "n"], ["b", "n - 1"], ["c", "n + 1"], ["d", "0"]],
    hints: ["The recursive call must work on a smaller version of the problem.", "It has to move toward the base case n == 0."],
  }),
  q({
    id: "rc-fill-2", concept: "recursive-case", difficulty: 3, answer: "c",
    prompt: `Which expression belongs in the blank so the program prints 3?\n\n${py(RC_FILL_2)}`,
    options: [["a", "n - 1"], ["b", "n % 10"], ["c", "n // 10"], ["d", "n - 10"]],
    hints: ["Each call should remove exactly one digit.", "Which operation drops the last digit of a number?", "Dropping the last letter of a word means keeping all but one letter, not subtracting one from it."],
  }),
  q({
    id: "rc-transfer-1", concept: "recursive-case", difficulty: 3, answer: "b", transfer: true,
    prompt: `Which expression belongs in the blank so is_even works for any non-negative n?\n\n${py(RC_TRANSFER_1)}`,
    options: [["a", "is_even(n - 1)"], ["b", "is_even(n - 2)"], ["c", "is_even(n + 2)"]],
    hints: ["Both base cases are small: 0 and 1.", "The new input must keep the same evenness as n and get closer to 0 or 1."],
  }),
  q({
    id: "rc-transfer-2", concept: "recursive-case", difficulty: 4, transfer: true,
    prompt: "Suppose you write a recursive function reverse(s) that reverses a string. Explain what its recursive case does and why repeated calls eventually reach the base case.",
    rubric: "Full credit needs all three: (1) the recursive case reverses the rest of the string (everything after the first character) via a recursive call and puts the first character at the end (reverse(s[1:]) + s[0], or an equivalent such as using the last character first); (2) each recursive call works on a string one character shorter; (3) the string eventually becomes empty or a single character, which is the base case returned directly. Partial credit if only two are present. No credit for answers that just say the function calls itself.",
    hints: ["Think about splitting the string into its first character and the rest.", "How long is the string passed to each recursive call compared with the previous one?"],
  }),

  // ---- tracing ----
  q({
    id: "tr-unwind-1", concept: "tracing", difficulty: 3, answer: "8",
    prompt: `What does this program print?\n\n${py(TR_UNWIND_1)}`,
    hints: ["Go down to the base case first, then work back up.", "f(1) is known; each outer call multiplies the value coming back by 2."],
  }),
  q({
    id: "tr-unwind-2", concept: "tracing", difficulty: 3, answer: "cba",
    prompt: `What does this program print?\n\n${py(TR_UNWIND_2)}`,
    hints: ["Note the order: the recursive result comes first, then s[0] is added on the end.", "Resolve the shortest string first and build up."],
  }),
  q({
    id: "tr-order-1", concept: "tracing", difficulty: 3, answer: "1",
    prompt: `What is the FIRST number this program prints?\n\n${py(TR_ORDER_1)}`,
    hints: ["Where is the print relative to the recursive call?", "No print runs until the deeper call has returned."],
  }),
  q({
    id: "tr-order-2", concept: "tracing", difficulty: 4, answer: "1",
    prompt: `What is the THIRD number this program prints?\n\n${py(TR_ORDER_2)}`,
    hints: ["There is a print before and a print after the recursive call.", "Write out the prints in the order they happen, going down and then back up."],
  }),
  q({
    id: "tr-transfer-1", concept: "tracing", difficulty: 4, answer: "6", transfer: true,
    prompt: `What does this program print?\n\n${py(TR_TRANSFER_1)}`,
    hints: ["Trace the pair (a, b) on each call.", "The base case returns a, and each outer call returns exactly what the inner call returned."],
  }),

  // ---- tree-recursion ----
  q({
    id: "tree-value-1", concept: "tree-recursion", difficulty: 4, answer: "5",
    prompt: `What does this program print?\n\n${py(TREE_FIB + "\n\nprint(fib(5))")}`,
    hints: ["Each call splits into two smaller calls.", "Compute fib(0) through fib(5) from the bottom up.", "Tracking a family tree: each person has two parents to look up."],
  }),
  q({
    id: "tree-calls-1", concept: "tree-recursion", difficulty: 4, answer: "9",
    prompt: `Using the same fib function, how many times is fib called in total, including the first call fib(4)?\n\n${py(TREE_FIB)}`,
    hints: ["Draw the calls as a tree.", "Every call except the base cases makes two more calls."],
  }),
  q({
    id: "tree-calls-2", concept: "tree-recursion", difficulty: 4, answer: "b",
    prompt: "As n grows, how does the number of calls made by the naive recursive fib(n) above grow?",
    options: [["a", "Linearly: about n calls"], ["b", "Exponentially: the count multiplies by a constant factor each time n increases by 1"], ["c", "Quadratically: about n squared calls"], ["d", "It stays constant"]],
    hints: ["Each call makes two more calls instead of one.", "Compare the call counts for fib(3), fib(4) and fib(5)."],
  }),
  q({
    id: "tree-transfer-1", concept: "tree-recursion", difficulty: 4, answer: "6", transfer: true,
    prompt: `What does this program print?\n\n${py(TREE_TRANSFER_1)}`,
    hints: ["Each call splits into two smaller calls.", "Count the base cases that return 1 and add them up."],
  }),
];

export const recursionCurriculum: Curriculum = {
  id: CID,
  slug: "recursion",
  title: "Recursion",
  version: "0.1.0",
  status: "draft",
  concepts: [
    { id: "functions", curriculum_id: CID, name: "Functions and return values", description: "Calling a function and using the value it returns, including what happens without a return statement.", prerequisite_concept_ids: [], difficulty: 1 },
    { id: "call-stack", curriculum_id: CID, name: "Call stack and frames", description: "Each call gets its own frame; frames stack up and are removed in last-in, first-out order.", prerequisite_concept_ids: ["functions"], difficulty: 2 },
    { id: "base-case", curriculum_id: CID, name: "Base case", description: "The input a recursive function answers directly, which is what makes the recursion stop.", prerequisite_concept_ids: ["call-stack"], difficulty: 2 },
    { id: "recursive-case", curriculum_id: CID, name: "Recursive case makes progress", description: "The recursive call must work on a smaller problem that moves toward the base case.", prerequisite_concept_ids: ["base-case"], difficulty: 3 },
    { id: "tracing", curriculum_id: CID, name: "Tracing returns as calls unwind", description: "Work after a recursive call happens as the calls return, in reverse order of the calls.", prerequisite_concept_ids: ["recursive-case"], difficulty: 3 },
    { id: "tree-recursion", curriculum_id: CID, name: "Multiple recursive calls", description: "Functions that call themselves more than once form a tree of calls, not a single chain.", prerequisite_concept_ids: ["tracing"], difficulty: 4 },
  ],
  questions,
  misconceptions: [
    { id: "mis-last-value-returned", concept_id: "functions", description: "Believes a function without a return statement returns the last value it computed.", indicators: ["fn-none-2: a", "fn-none-1: Hi Ada"] },
    { id: "mis-print-is-return", concept_id: "functions", description: "Treats printing a value as the same as returning it.", indicators: ["fn-none-1: Hi Ada", "fn-none-1: Ada"] },
    { id: "mis-shared-frame", concept_id: "call-stack", description: "Thinks all recursive calls share one set of local variables.", indicators: ["cs-local-1: 0", "cs-local-1: 10"] },
    { id: "mis-stack-off-by-one", concept_id: "call-stack", description: "Miscounts frames, forgetting the call that reaches the base case or the frame still waiting.", indicators: ["cs-peak: 3", "cs-frames-1: 2", "cs-frames-1: 4"] },
    { id: "mis-stops-itself", concept_id: "base-case", description: "Believes recursion stops by itself without an explicit base case.", indicators: ["bc-missing-1: a", "bc-missing-1: c"] },
    { id: "mis-unreachable-base", concept_id: "base-case", description: "Does not check whether the input can ever reach the base case.", indicators: ["bc-missing-2: a", "bc-missing-2: d", "bc-transfer-1: b", "bc-transfer-1: c"] },
    { id: "mis-base-value-zero", concept_id: "base-case", description: "Uses 0 as the base value regardless of the operation (e.g. for a product).", indicators: ["bc-value-1: 0"] },
    { id: "mis-no-progress", concept_id: "recursive-case", description: "Writes a recursive call whose input does not move toward the base case.", indicators: ["rc-progress-1: a", "rc-progress-1: b", "rc-progress-1: d", "rc-fill-1: a", "rc-fill-1: c", "rc-transfer-1: c"] },
    { id: "mis-work-before-unwind", concept_id: "tracing", description: "Thinks work placed after the recursive call happens on the way down rather than as calls unwind.", indicators: ["tr-order-1: 3", "tr-order-2: 2"] },
    { id: "mis-single-chain", concept_id: "tree-recursion", description: "Pictures recursion as one chain of calls, undercounting calls when a function calls itself twice.", indicators: ["tree-calls-1: 4", "tree-calls-1: 5", "tree-calls-2: a"] },
  ],
};
