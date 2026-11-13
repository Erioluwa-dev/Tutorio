// DRAFT content: recursion curriculum seed (C-001).
// Answer keys were verified by executing the Python snippets (see the Architect's
// verify scripts). Human review is pending; status stays `draft` and becomes
// `reviewed` only after a human signs off on the answer keys.
import type { Curriculum, Question, Rubric } from "@tutorio/core";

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
  rubric?: Rubric;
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
    verification_tier: "grounded",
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

// ---- bank expansion: additional variant groups ----
const FN_ARGS_1 = `def sub(a, b):
    return a - b

print(sub(4, 10))`;
const FN_SCOPE_1 = `def bump(x):
    x = x + 1
    return x

n = 5
bump(n)
print(n)`;
const FN_EARLY_1 = `def first_even(a, b):
    if a % 2 == 0:
        return a
    if b % 2 == 0:
        return b
    return 0

print(first_even(4, 6))`;
const FN_DEFINE_1 = `def shout():
    print("hey")

shout
shout()
shout`;
const FN_TRANSFER_2 = `def apply_discount(price, pct):
    return price - price * pct // 100

def checkout(price):
    return apply_discount(apply_discount(price, 50), 10)

print(checkout(200))`;
const CS_SEQ_1 = `def a():
    return 1

def b():
    return 2

def run():
    a()
    b()
    a()

run()`;
const CS_PARAM_1 = `def f(n):
    n = n + 1
    if n < 3:
        f(n)
    return n

print(f(0))`;
const CS_BELOW_1 = `def log():
    return 1 / 0

def save():
    log()

def load():
    return 5

def run():
    load()
    save()

run()`;
const CS_TRANSFER_UNDO_1 = `stack = []
for word in ["a", "b", "c"]:
    stack.append(word)

stack.pop()
stack.append("d")
print(stack.pop() + stack.pop())`;
const BC_WHICH_1 = `def f(n):
    if n == 0:
        return "zero"
    if n == 1:
        return "one"
    return f(n - 2)

print(f(5))`;
const BC_LATE_1 = `def total(n):
    result = total(n - 1)
    if n == 0:
        return 0
    return result + n

print(total(3))`;
const BC_CONDITION_1 = `def biggest(items):
    if ____:
        return items[0]
    return max(items[0], biggest(items[1:]))

print(biggest([4, 9, 2]))  # should print 9`;
const BC_TRANSFER_SEARCH_1 = `def search(items, target, lo, hi):
    if lo > hi:
        return -1
    mid = (lo + hi) // 2
    if items[mid] == target:
        return mid
    if items[mid] < target:
        return search(items, target, mid + 1, hi)
    return search(items, target, lo, mid - 1)

print(search([1, 3, 5, 7, 9], 4, 0, 4))`;
const RC_COMBINE_1 = `def length(items):
    if items == []:
        return 0
    return ____ + length(items[1:])

print(length([5, 6, 7]))  # should print 3`;
const RC_HALVE_1 = `def halvings(n):
    if n <= 1:
        return 0
    return 1 + halvings(n // 2)

print(halvings(16))`;
const RC_TRANSFER_PAL_1 = `def is_pal(s):
    if len(s) <= 1:
        return True
    if s[0] != s[-1]:
        return False
    return is_pal(____)

print(is_pal("abcba"))  # should print True`;
const TR_ACCUM_1 = `def go(n, acc):
    if n == 0:
        return acc
    return go(n - 1, acc * 2)

print(go(3, 5))`;
const TR_BRANCH_1 = `def steps(n):
    if n == 1:
        return 0
    if n % 2 == 0:
        return 1 + steps(n // 2)
    return 1 + steps(3 * n + 1)

print(steps(3))`;
const TR_DISCARD_1 = `def total(n):
    if n == 0:
        return 0
    total(n - 1)
    return n

print(total(3))`;
const TR_MUTUAL_1 = `def ping(n):
    if n == 0:
        return "end"
    return pong(n - 1)

def pong(n):
    if n == 0:
        return "end"
    return "p" + ping(n - 1)

print(ping(4))`;
const TR_TRANSFER_BIN_1 = `def to_bin(n):
    if n == 0:
        return ""
    return to_bin(n // 2) + str(n % 2)

print(to_bin(6))`;
const TR_EXPLAIN_1 = `def show(n):
    if n == 0:
        return
    show(n - 1)
    print(n)

show(3)`;
const TREE_DOUBLE_1 = `def f(n):
    if n == 0:
        return 1
    return f(n - 1) + f(n - 1)`;
const TREE_ORDER_1 = `def walk(n):
    if n == 0:
        return
    print(n, end="")
    walk(n - 1)
    walk(n - 1)

walk(3)`;
const TREE_MEMO_1 = `calls = 0
cache = {}

def fib(n):
    global calls
    calls += 1
    if n < 2:
        return n
    if n in cache:
        return cache[n]
    cache[n] = fib(n - 1) + fib(n - 2)
    return cache[n]

fib(6)
print(calls)`;
const TREE_NESTED_1 = `def total(x):
    if isinstance(x, int):
        return x
    return sum(total(item) for item in x)

print(total([1, [2, 3], [[4]]]))`;
const TREE_TRANSFER_HEIGHT_1 = `def leaf(v):
    return {"v": v, "l": None, "r": None}

tree = {"v": 1, "l": leaf(2), "r": {"v": 3, "l": leaf(4), "r": None}}

def height(t):
    if t is None:
        return 0
    return 1 + max(height(t["l"]), height(t["r"]))

print(height(tree))`;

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
  q({
    id: "fn-args-1", concept: "functions", difficulty: 1, answer: "-6",
    prompt: `What does this program print?\n\n${py(FN_ARGS_1)}`,
    hints: ["Match the arguments to the parameters by position: which value becomes a, and which becomes b?", "The function returns a - b, so the order of the two numbers matters.", "Subtraction is not symmetric: 10 - 4 and 4 - 10 are different results."],
  }),
  q({
    id: "fn-scope-1", concept: "functions", difficulty: 2, answer: "5",
    prompt: `What does this program print?\n\n${py(FN_SCOPE_1)}`,
    hints: ["Which variable does the line x = x + 1 change: the parameter inside bump, or n outside it?", "The parameter x is a separate name that starts out holding a copy of the value passed in.", "Changing a photocopy of a page does not change the original page."],
  }),
  q({
    id: "fn-early-1", concept: "functions", difficulty: 2, answer: "4",
    prompt: `What does this program print?\n\n${py(FN_EARLY_1)}`,
    hints: ["Check the first if statement with a = 4.", "Once a return statement runs, the function ends immediately.", "Lines after a return that has already run are never reached in that call."],
  }),
  q({
    id: "fn-define-1", concept: "functions", difficulty: 1, answer: "1",
    prompt: `How many times is "hey" printed when this program runs? Answer with a number.\n\n${py(FN_DEFINE_1)}`,
    hints: ["Look at the three lines after the definition: which of them have parentheses?", "Writing a function's name alone refers to the function; it does not run it.", "Mentioning a recipe by name is not the same as cooking it."],
  }),
  q({
    id: "fn-transfer-pricing-1", concept: "functions", difficulty: 2, answer: "90", transfer: true,
    prompt: `A shop applies two discounts in a row at checkout. What does this program print?\n\n${py(FN_TRANSFER_2)}`,
    hints: ["Evaluate the inner apply_discount call first.", "Its result is the price passed to the outer apply_discount call.", "After the first discount the price is no longer 200, so the second discount works on the smaller amount."],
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
  q({
    id: "cs-sequential-1", concept: "call-stack", difficulty: 2, answer: "2",
    prompt: `What is the maximum number of frames (counting run, a and b) on the call stack at the same time? Do not count the main program.\n\n${py(CS_SEQ_1)}`,
    hints: ["A frame stays on the stack only while its call is still running.", "Calls to a and b are made one after another, not inside each other.", "When a returns, its frame is gone before b is called."],
  }),
  q({
    id: "cs-param-1", concept: "call-stack", difficulty: 3, answer: "1",
    prompt: `What does this program print?\n\n${py(CS_PARAM_1)}`,
    hints: ["Each call to f has its own n, a separate copy of the parameter.", "Inside the outermost call, n is changed once and the inner call cannot change it again.", "Work out what the outermost call's n is right before it returns."],
  }),
  q({
    id: "cs-below-1", concept: "call-stack", difficulty: 3, answer: "c",
    prompt: `The error happens inside \`log\`. When it happens, which function's frame is directly beneath the frame of \`log\` on the call stack?\n\n${py(CS_BELOW_1)}`,
    options: [["a", "run"], ["b", "load"], ["c", "save"]],
    hints: ["The frame directly beneath is the caller of log.", "Has load already returned by the time save is called?", "Frames of calls that have already returned are no longer on the stack."],
  }),
  q({
    id: "cs-transfer-undo-1", concept: "call-stack", difficulty: 3, answer: "db", transfer: true,
    prompt: `A text editor keeps its undo history in a list used like a stack. What does this program print?\n\n${py(CS_TRANSFER_UNDO_1)}`,
    hints: ["pop() removes and returns the item most recently added.", "Track the list after each step: what is in it after the first pop and the append of \"d\"?", "The two pop() calls in the last line run left to right, so their results are joined in that order."],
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
  q({
    id: "bc-which-1", concept: "base-case", difficulty: 3, answer: "one",
    prompt: `What does this program print?\n\n${py(BC_WHICH_1)}`,
    hints: ["This function has two base cases. List the values of n that f is called with.", "Each recursive call subtracts 2, so check which base case the sequence lands on.", "Starting from 5 and subtracting 2 repeatedly never produces an even number."],
  }),
  q({
    id: "bc-late-1", concept: "base-case", difficulty: 3, answer: "c",
    prompt: `What happens when this program runs?\n\n${py(BC_LATE_1)}`,
    options: [["a", "It prints 6"], ["b", "It prints 3"], ["c", "Python raises a RecursionError"], ["d", "It prints 0"]],
    hints: ["Look at the order of the lines: which runs first, the recursive call or the check for n == 0?", "A base case only helps if it is checked before the function recurses again.", "Follow n downward from 3: does the line with n == 0 ever get to run?"],
  }),
  q({
    id: "bc-condition-1", concept: "base-case", difficulty: 3, answer: "b",
    prompt: `Which condition belongs in the blank so the program prints 9?\n\n${py(BC_CONDITION_1)}`,
    options: [["a", "len(items) == 0"], ["b", "len(items) == 1"], ["c", "items[0] > 0"]],
    hints: ["The base case must be an input the function can answer directly, and the line below it reads items[0].", "What happens to items[0] when the list is empty?", "The smallest list that has a biggest element is a list with exactly one item."],
  }),
  q({
    id: "bc-transfer-search-1", concept: "base-case", difficulty: 3, answer: "-1", transfer: true,
    prompt: `This function looks for a target in a sorted list by repeatedly narrowing the range lo..hi. What does this program print?\n\n${py(BC_TRANSFER_SEARCH_1)}`,
    hints: ["Trace lo and hi on each call; the range shrinks every time.", "The target 4 is not in the list, so no call ever finds it.", "Eventually lo moves past hi: which return statement handles an empty range?"],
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
    rubric: {
      profile: "explain_concept",
      must_include: [
        { id: "rest-plus-end", description: "The recursive case reverses the rest of the string with a recursive call and puts the remaining character on the other end (for example reverse(s[1:]) + s[0], or the last character first)." },
        { id: "shorter", description: "Each recursive call is given a string one character shorter than before." },
        { id: "base", description: "The string eventually becomes empty (or one character long), which is the base case and is returned as it is." },
      ],
      common_mistakes: [
        { id: "same-input", description: "Says the recursive call receives the same string, or a longer one.", misconception_id: "mis-no-progress" },
      ],
      no_credit: ["The function calls itself until it is done.", "It uses recursion to reverse the string."],
      partial_min: 2,
    },
    hints: ["Think about splitting the string into its first character and the rest.", "How long is the string passed to each recursive call compared with the previous one?"],
  }),
  q({
    id: "rc-combine-1", concept: "recursive-case", difficulty: 3, answer: "b",
    prompt: `Which expression belongs in the blank so the program prints 3?\n\n${py(RC_COMBINE_1)}`,
    options: [["a", "items[0]"], ["b", "1"], ["c", "0"], ["d", "len(items)"]],
    hints: ["The recursive call answers the same question for the rest of the list.", "Each item should contribute the same small amount to the total.", "If every item adds its own value, the result measures the values and not the number of items."],
  }),
  q({
    id: "rc-trust-1", concept: "recursive-case", difficulty: 2, answer: "120",
    prompt: "A function fact(n) uses the recursive case `return n * fact(n - 1)`. Assume the recursive call is correct, so fact(4) returns 24. What does fact(5) return? Answer with a single number.",
    hints: ["You do not need to expand fact(4) again; trust the value you are given.", "Substitute n = 5 into the recursive case.", "The recursive case multiplies n by the answer for the next smaller input."],
  }),
  q({
    id: "rc-halve-1", concept: "recursive-case", difficulty: 3, answer: "4",
    prompt: `What does this program print?\n\n${py(RC_HALVE_1)}`,
    hints: ["The input does not shrink by 1 here; write down the sequence of values of n.", "Each call adds 1 to the result of the call with the halved input.", "Count the calls made before n reaches the base case, not including the base case call itself."],
  }),
  q({
    id: "rc-transfer-pal-1", concept: "recursive-case", difficulty: 3, answer: "b", transfer: true,
    prompt: `A palindrome reads the same forwards and backwards. Which expression belongs in the blank so the program prints True?\n\n${py(RC_TRANSFER_PAL_1)}`,
    options: [["a", "s[1:]"], ["b", "s[1:-1]"], ["c", "s[:-1]"], ["d", "s"]],
    hints: ["The first and last characters have just been compared and matched.", "The remaining problem should be the part of the string that has not been checked yet.", "Which choice removes both ends, and not only one of them?"],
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
  q({
    id: "tr-accum-1", concept: "tracing", difficulty: 3, answer: "40",
    prompt: `What does this program print?\n\n${py(TR_ACCUM_1)}`,
    hints: ["Here the running value acc is passed down in the arguments instead of being built on the way back up.", "Write each call as go(n, acc) and change both numbers at each step.", "When the base case returns acc, each outer call simply passes that value back unchanged."],
  }),
  q({
    id: "tr-branch-1", concept: "tracing", difficulty: 4, answer: "7",
    prompt: `What does this program print?\n\n${py(TR_BRANCH_1)}`,
    hints: ["Each call picks only one of the two recursive calls, depending on whether n is even or odd.", "Write the chain of values of n starting from 3 until it reaches the base case.", "Every call except the base case adds 1, so count the calls that are not the base case."],
  }),
  q({
    id: "tr-discard-1", concept: "tracing", difficulty: 3, answer: "3",
    prompt: `What does this program print?\n\n${py(TR_DISCARD_1)}`,
    hints: ["Look at what happens to the value returned by total(n - 1).", "A returned value is only used if the caller stores it or returns it.", "The last line of each call returns n itself."],
  }),
  q({
    id: "tr-mutual-1", concept: "tracing", difficulty: 4, answer: "ppend",
    prompt: `What does this program print?\n\n${py(TR_MUTUAL_1)}`,
    hints: ["The two functions call each other; follow the call chain starting from ping(4).", "Only pong adds a letter to the result.", "Resolve the innermost call first and add letters as each call returns."],
  }),
  q({
    id: "tr-transfer-bin-1", concept: "tracing", difficulty: 4, answer: "110", transfer: true,
    prompt: `This function converts a number to its binary digits. What does this program print?\n\n${py(TR_TRANSFER_BIN_1)}`,
    hints: ["Find the values of n that to_bin is called with, going down to the base case.", "The digit n % 2 is added after the recursive call returns.", "The innermost call finishes first, so its digit ends up leftmost in the result."],
  }),

  // ---- tree-recursion ----
  q({
    id: "tree-value-1", concept: "tree-recursion", difficulty: 4, answer: "5",
    prompt: `What does this program print?\n\n${py(TREE_FIB + "\n\nprint(fib(5))")}`,
    hints: ["Each call splits into two smaller calls.", "Compute fib(0) through fib(5) from the bottom up.", "Tracking a family tree: each person has two parents to look up."],
  }),
  q({
    id: "tree-calls-1", concept: "tree-recursion", difficulty: 4, answer: "9",
    prompt: `Using this fib function, how many times is fib called in total, including the first call fib(4)?\n\n${py(TREE_FIB)}`,
    hints: ["Draw the calls as a tree.", "Every call except the base cases makes two more calls."],
  }),
  q({
    id: "tree-calls-2", concept: "tree-recursion", difficulty: 4, answer: "b",
    prompt: `As n grows, how does the number of calls made by this naive recursive fib(n) grow?\n\n${py(TREE_FIB)}`,
    options: [["a", "Linearly: about n calls"], ["b", "Exponentially: the count multiplies by a constant factor each time n increases by 1"], ["c", "Quadratically: about n squared calls"], ["d", "It stays constant"]],
    hints: ["Each call makes two more calls instead of one.", "Compare the call counts for fib(3), fib(4) and fib(5)."],
  }),
  q({
    id: "tree-transfer-1", concept: "tree-recursion", difficulty: 4, answer: "6", transfer: true,
    prompt: `What does this program print?\n\n${py(TREE_TRANSFER_1)}`,
    hints: ["Each call splits into two smaller calls.", "Count the base cases that return 1 and add them up."],
  }),
  q({
    id: "tree-double-1", concept: "tree-recursion", difficulty: 4, answer: "15",
    prompt: `How many times is f called in total when running f(3), including the first call?\n\n${py(TREE_DOUBLE_1)}`,
    hints: ["Draw the calls as a tree: each call that is not a base case makes two calls.", "Count the calls level by level, starting with 1 call at the top.", "The levels have 1, 2, 4, ... calls, down to the level where n is 0."],
  }),
  q({
    id: "tree-order-1", concept: "tree-recursion", difficulty: 4, answer: "3211211",
    prompt: `All prints appear on one line with no spaces. What does this program print?\n\n${py(TREE_ORDER_1)}`,
    hints: ["Each call prints n first, then makes its first recursive call completely before the second one starts.", "walk(3) prints 3, then runs walk(2) in full, then runs walk(2) again.", "What does walk(2) print on its own?"],
  }),
  q({
    id: "tree-memo-1", concept: "tree-recursion", difficulty: 4, answer: "11",
    prompt: `This version of fib remembers results in a dictionary. How many times is fib called in total, including the first call fib(6)?\n\n${py(TREE_MEMO_1)}`,
    hints: ["A call still counts even if it returns immediately from the cache.", "The first branch of the tree goes all the way down before anything is cached.", "Calls that hit the cache or the base case still count, but they make no further calls."],
  }),
  q({
    id: "tree-nested-1", concept: "tree-recursion", difficulty: 4, answer: "10",
    prompt: `What does this program print?\n\n${py(TREE_NESTED_1)}`,
    hints: ["A list can contain numbers and other lists; total calls itself once for each item.", "A number is the base case and is returned as it is.", "Work from the innermost list outward, adding up each list's items."],
  }),
  // ---- explain-it questions graded against a rubric (free text) ----
  q({
    id: "cs-explain-1", concept: "call-stack", difficulty: 4,
    prompt: "A recursive function calls itself several times, and each call has its own value of n. In your own words, explain how Python keeps track of each call's n and knows where to continue when a call finishes.",
    rubric: {
      profile: "explain_concept",
      must_include: [
        { id: "frame-per-call", description: "Each call gets its own frame that holds its own local variables, including its own n." },
        { id: "stack-order", description: "Frames are added to the call stack as calls are made and removed in last-in, first-out order as they return." },
        { id: "resume", description: "When a call returns, the caller's frame is resumed where it left off, with its own n unchanged." },
      ],
      common_mistakes: [
        { id: "shared-n", description: "Says all the calls share one n or one set of variables.", misconception_id: "mis-shared-frame" },
      ],
      no_credit: ["Python remembers it.", "It uses the stack."],
      partial_min: 2,
    },
    hints: ["Think about what Python creates every time any function is called.", "Where do those records go while a call is waiting for another call to finish?", "Which record is removed first when calls start returning?"],
  }),
  q({
    id: "bc-explain-1", concept: "base-case", difficulty: 4,
    prompt: "In your own words, explain what a base case is in a recursive function, and what happens if the function has no base case or can never reach it.",
    rubric: {
      profile: "explain_concept",
      must_include: [
        { id: "answers-directly", description: "A base case is an input the function answers directly, without calling itself again." },
        { id: "stops-recursion", description: "Reaching the base case is what stops the chain of recursive calls." },
        { id: "no-base-fails", description: "Without a reachable base case the calls never stop, so the program fails (in Python, a RecursionError when the stack limit is reached)." },
      ],
      common_mistakes: [
        { id: "stops-itself", description: "Says recursion stops on its own, or after some number of calls, even without a base case.", misconception_id: "mis-stops-itself" },
      ],
      no_credit: ["It is the end of the function.", "It is the most basic case."],
      partial_min: 2,
    },
    hints: ["Think about an input the function could answer without any more work.", "What would make a chain of calls to the same function come to an end?", "Imagine every call always makes another call: what does Python eventually do?"],
  }),
  q({
    id: "tr-explain-1", concept: "tracing", difficulty: 4,
    prompt: `This program prints 1, 2 and 3 on separate lines, even though show is first called with 3. Explain why the numbers come out in increasing order.\n\n${py(TR_EXPLAIN_1)}`,
    rubric: {
      profile: "explain_concept",
      must_include: [
        { id: "call-before-print", description: "Each call makes its recursive call before printing, so its print has to wait until that call has returned." },
        { id: "deepest-first", description: "The calls go all the way down to show(0) first, so the deepest printing call, show(1), is the first to finish and print." },
        { id: "unwind-order", description: "The waiting calls then finish in the reverse of the order they started (as the calls unwind), giving 1, 2, 3." },
      ],
      common_mistakes: [
        { id: "print-on-way-down", description: "Says the numbers are printed as each call is made, on the way down.", misconception_id: "mis-work-before-unwind" },
      ],
      no_credit: ["Because recursion goes backwards.", "Because it counts up."],
      partial_min: 2,
    },
    hints: ["Look at which line comes first in show: the recursive call or the print.", "Which call is the first one that actually reaches its print line?", "Picture the calls returning one at a time: in what order do they resume?"],
  }),
  q({
    id: "tree-transfer-height-1", concept: "tree-recursion", difficulty: 4, answer: "3", transfer: true,
    prompt: `Each node of a binary tree is a dictionary with a value and a left and right child (None when missing). The height is the number of nodes on the longest path from the root down. What does this program print?\n\n${py(TREE_TRANSFER_HEIGHT_1)}`,
    hints: ["height calls itself on both children, then keeps the larger result.", "An empty child (None) has height 0.", "Compare the left branch of the root with the right branch, and add 1 for the root."],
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
    { id: "mis-shared-frame", concept_id: "call-stack", description: "Thinks all recursive calls share one set of local variables.", indicators: ["cs-local-1: 0", "cs-local-1: 10", "cs-param-1: 3"] },
    { id: "mis-frames-persist", concept_id: "call-stack", description: "Thinks a call's frame stays on the stack after the call has returned.", indicators: ["cs-sequential-1: 3", "cs-sequential-1: 4", "cs-below-1: b"] },
    { id: "mis-stack-off-by-one", concept_id: "call-stack", description: "Miscounts frames, forgetting the call that reaches the base case or the frame still waiting.", indicators: ["cs-peak: 3", "cs-frames-1: 2", "cs-frames-1: 4"] },
    { id: "mis-stops-itself", concept_id: "base-case", description: "Believes recursion stops by itself without an explicit base case.", indicators: ["bc-missing-1: a", "bc-missing-1: c"] },
    { id: "mis-unreachable-base", concept_id: "base-case", description: "Does not check whether the input can ever reach the base case.", indicators: ["bc-missing-2: a", "bc-missing-2: d", "bc-late-1: a", "bc-late-1: b", "bc-late-1: d", "bc-transfer-1: b", "bc-transfer-1: c"] },
    { id: "mis-base-value-zero", concept_id: "base-case", description: "Uses 0 as the base value regardless of the operation (e.g. for a product).", indicators: ["bc-value-1: 0"] },
    { id: "mis-no-progress", concept_id: "recursive-case", description: "Writes a recursive call whose input does not move toward the base case.", indicators: ["rc-progress-1: a", "rc-progress-1: b", "rc-progress-1: d", "rc-fill-1: a", "rc-fill-1: c", "rc-transfer-1: c", "rc-transfer-pal-1: d"] },
    { id: "mis-work-before-unwind", concept_id: "tracing", description: "Thinks work placed after the recursive call happens on the way down rather than as calls unwind.", indicators: ["tr-order-1: 3", "tr-order-2: 2", "tr-transfer-bin-1: 011"] },
    { id: "mis-single-chain", concept_id: "tree-recursion", description: "Pictures recursion as one chain of calls, undercounting calls when a function calls itself twice.", indicators: ["tree-calls-1: 4", "tree-calls-1: 5", "tree-calls-2: a", "tree-double-1: 4"] },
    { id: "mis-discarded-result", concept_id: "tracing", description: "Believes the value returned by a recursive call is used automatically, even when the caller neither stores nor returns it.", indicators: ["tr-discard-1: 6"] },
  ],
};
