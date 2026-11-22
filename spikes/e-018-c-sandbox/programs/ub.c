#include <stdio.h>
int main(){ int a[3]; int *p=0; a[100000]=1; printf("before\n"); printf("%d\n", *p); printf("after\n"); return 0; }
