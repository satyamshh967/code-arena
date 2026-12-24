images:
	for t in python node cpp java; do docker build -q --target $$t -t codearena-$$t . || exit 1; done
.PHONY: images
