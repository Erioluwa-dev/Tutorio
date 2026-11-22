#include <stdio.h>
#include <stdlib.h>
#include <string.h>
struct P { int x; double y; char name[16]; };
union U { int i; float f; };
enum Color { RED, GREEN = 5, BLUE };
#define SQ(x) ((x)*(x))
static int add(int *a, int b) { *a += b; return *a; }
int main(void) {
  int n; char w[32];
  if (scanf("%d %31s", &n, w) != 2) return 1;
  int v = 3; int *p = &v; add(p, n);
  printf("ptr %d sq %d\n", *p, SQ(n));
  struct P s; s.x = 7; s.y = 2.5; strcpy(s.name, w);
  printf("struct %d %.2f %s %zu\n", s.x, s.y, s.name, strlen(s.name));
  char *h = malloc(10); strcpy(h, "heap"); strcat(h, "!"); printf("%s %d\n", h, strcmp(h, "heap"));
  free(h);
  union U u; u.i = 1; enum Color c = BLUE; printf("%d %d %d\n", u.i, c, 6 & 3 | 8 << 1);
  int arr[5] = {5,3,1,4,2}; int sum = 0; for (int i = 0; i < 5; i++) sum += arr[i]; printf("sum %d %5.1f|%-4d|%04d|%x|%c\n", sum, 3.14159, 42, 42, 255, 'A');
  FILE *f = fopen("data.txt", "w"); if (!f) { puts("fopen w failed"); return 2; }
  fprintf(f, "10 20\n"); fclose(f);
  f = fopen("data.txt", "r"); int a, b; fscanf(f, "%d %d", &a, &b); fclose(f); printf("file %d\n", a + b);
  f = fopen("in.txt", "r"); char line[64]; if (f && fgets(line, 64, f)) printf("pre %s", line);
  return 0;
}
