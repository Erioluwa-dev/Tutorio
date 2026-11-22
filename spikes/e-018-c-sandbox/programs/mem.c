#include <stdlib.h>
#include <stdio.h>
int main(){ for(;;){ char*p=malloc(1<<24); if(!p){puts("oom");return 0;} for(int i=0;i<(1<<24);i+=4096)p[i]=1; } }
