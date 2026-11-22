#include <stdio.h>
int f(int n){ return f(n+1)+1; }
int main(){ printf("%d\n", f(0)); }
