#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <math.h>
#include <ctype.h>
int cmp(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
int main(void) {
  char c = (char)200;
  printf("sizeof int %zu long %zu ptr %zu size_t %zu double %zu ldbl %zu\n", sizeof(int), sizeof(long), sizeof(void *), sizeof(size_t), sizeof(double), sizeof(long double));
  printf("char200 %d INT_MAX %d LONG_MAX %ld\n", c, INT_MAX, LONG_MAX);
  int a[5] = {5, 3, 1, 4, 2}; qsort(a, 5, sizeof a[0], cmp); for (int i = 0; i < 5; i++) printf("%d", a[i]); printf("\n");
  printf("%.3f %d %c %d\n", sqrt(2.0) + pow(2, 10), abs(-4), toupper('q'), atoi("42"));
  int x, y; int n = scanf("%d", &x); printf("n=%d\n", n); n = scanf("%d", &y); printf("n2=%d\n", n);
  char s[10]; printf("%d\n", (int)strlen(strncpy(s, "hello", 9)));
  struct { char a; int b; char c; } st; printf("struct size %zu\n", sizeof st);
  printf("%d\n", strcmp("a", "c"));
  FILE *f = fopen("sub/none.txt", "r"); printf("%s\n", f ? "opened" : "null");
  FILE *g = fopen("out.txt", "w+"); fputs("line1\nline2\n", g); rewind(g); char buf[20]; fgets(buf, 20, g); printf("%s", buf); fclose(g);
  return 3;
}
