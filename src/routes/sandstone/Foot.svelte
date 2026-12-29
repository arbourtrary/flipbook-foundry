<script lang="ts">
	import { Row, Text, Link } from '$lib/ds';
	import { REPO, AUTHOR } from '$lib/site';
</script>

<footer>
	<Row justify="between" align="baseline" wrap>
		<Text variant="small" color="ink-2">
			Sandstone, from <Link href="/">Flipbook Foundry</Link>. Code under MIT, fonts under the SIL Open Font License.<br />
			Made by <Link href={AUTHOR}>arbourtrary</Link> · <Link href="{REPO}/tree/main/packages/sandstone">GitHub</Link>
		</Text>
	</Row>
</footer>
